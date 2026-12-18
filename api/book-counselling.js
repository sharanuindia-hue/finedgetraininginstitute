
const crypto = require("crypto");
const nodemailer = require("nodemailer");

const TIME_ZONE = "Asia/Kolkata";
const SLOT_MINUTES = 20;
const OPEN_MINUTES = 10 * 60;
const CLOSE_MINUTES = 19 * 60;

function getISTParts(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);

  return Object.fromEntries(
    parts.filter(p => p.type !== "literal").map(p => [p.type, p.value])
  );
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Temporary protected email test - does not create a booking.
  if (req.body?.action === "email_test") {
    const expectedToken = process.env.EMAIL_TEST_TOKEN;
    const suppliedToken = req.body?.token || "";
    const recipient = req.body?.to || "";

    if (
      !expectedToken ||
      typeof suppliedToken !== "string" ||
      suppliedToken.length !== expectedToken.length ||
      !crypto.timingSafeEqual(
        Buffer.from(suppliedToken),
        Buffer.from(expectedToken)
      )
    ) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    if (
      typeof recipient !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)
    ) {
      return res.status(400).json({ error: "Invalid recipient email" });
    }

    try {
      const transporter = nodemailer.createTransport({
        host: "smtpout.secureserver.net",
        port: 465,
        secure: true,
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS
        }
      });

      await transporter.sendMail({
        from: `"Finedge Training Institute" <${process.env.EMAIL_USER}>`,
        to: recipient,
        subject: "Finedge SMTP Test",
        text: "Your Finedge email delivery test was successful."
      });

      return res.status(200).json({ success: true, message: "Test email sent." });
    } catch (error) {
      console.error("SMTP test failed:", error.message);
      return res.status(500).json({ success: false, error: "SMTP delivery failed." });
    }
  }

  
  const {
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    SUPABASE_URL,
    SUPABASE_SECRET_KEY
  } = process.env;

  if (
    !GOOGLE_CLIENT_ID ||
    !GOOGLE_CLIENT_SECRET ||
    !SUPABASE_URL ||
    !SUPABASE_SECRET_KEY
  ) {
    return res.status(500).json({
      error: "Server configuration incomplete"
    });
  }

  const {
    full_name,
    mobile,
    email,
    qualification,
    programme,
    career_goal,
    appointment_start
  } = req.body || {};

  const fields = {
    full_name,
    mobile,
    email,
    qualification,
    programme,
    career_goal
  };

  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== "string" || !value.trim()) {
      return res.status(400).json({
        error: `Please provide ${key}`
      });
    }
  }

  if (
    full_name.trim().length > 120 ||
    mobile.trim().length > 20 ||
    email.trim().length > 254 ||
    qualification.trim().length > 150 ||
    programme.trim().length > 150 ||
    career_goal.trim().length > 2000
  ) {
    return res.status(400).json({
      error: "One or more fields are too long"
    });
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return res.status(400).json({
      error: "Invalid email address"
    });
  }

  if (!/^[+0-9\s()-]{8,20}$/.test(mobile.trim())) {
    return res.status(400).json({
      error: "Invalid mobile number"
    });
  }

  if (
    typeof appointment_start !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.\d{3})?(?:Z|[+-]\d{2}:\d{2})$/.test(appointment_start)
  ) {
    return res.status(400).json({
      error: "Invalid appointment time"
    });
  }

  const startDate = new Date(appointment_start);

  if (Number.isNaN(startDate.getTime())) {
    return res.status(400).json({
      error: "Invalid appointment date"
    });
  }

  const endDate = new Date(
    startDate.getTime() + SLOT_MINUTES * 60000
  );

  const ist = getISTParts(startDate);
  const weekday = ist.weekday;
  const localMinutes =
    Number(ist.hour) * 60 + Number(ist.minute);

  if (
    weekday === "Sun" ||
    Number(ist.second) !== 0 ||
    !["00", "20", "40"].includes(ist.minute) ||
    localMinutes < OPEN_MINUTES ||
    localMinutes + SLOT_MINUTES > CLOSE_MINUTES ||
    startDate.getTime() <= Date.now()
  ) {
    return res.status(400).json({
      error: "Please select a future 20-minute slot, Monday to Saturday, between 10 AM and 7 PM IST."
    });
  }

  const base = `${SUPABASE_URL}/rest/v1`;

  const headers = {
    apikey: SUPABASE_SECRET_KEY,
    Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
    "Content-Type": "application/json"
  };

  let bookingId = null;
  let eventId = null;

  try {
    // Reserve the slot in Supabase first.
    const reservation = await fetch(
      `${base}/counselling_bookings`,
      {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "return=representation"
        },
        body: JSON.stringify({
          full_name: full_name.trim(),
          mobile: mobile.trim(),
          email: email.trim().toLowerCase(),
          qualification: qualification.trim(),
          programme: programme.trim(),
          career_goal: career_goal.trim(),
          appointment_start: startDate.toISOString(),
          appointment_end: endDate.toISOString(),
          booking_status: "pending"
        })
      }
    );

    if (!reservation.ok) {
      const errorText = await reservation.text();

      console.error(
        "Reservation rejected:",
        reservation.status,
        errorText
      );

      if (reservation.status === 409) {
        return res.status(409).json({
          error: "This appointment slot is already booked. Please choose another."
        });
      }

      return res.status(409).json({
        error: "This slot could not be reserved. Please refresh availability and try another slot."
      });
    }

    const reservedRows = await reservation.json();
    bookingId = reservedRows[0]?.id;

    if (!bookingId) {
      throw new Error("Database did not return booking ID");
    }

    // Refresh the Google access token.
    const credentialResponse = await fetch(
      `${base}/google_calendar_credentials?id=eq.1&select=refresh_token`,
      { headers }
    );

    if (!credentialResponse.ok) {
      throw new Error("Could not retrieve Google credentials");
    }

    const credentials = await credentialResponse.json();

    if (!credentials.length || !credentials[0].refresh_token) {
      throw new Error("Google Calendar is not connected");
    }

    const tokenResponse = await fetch(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          refresh_token: credentials[0].refresh_token,
          grant_type: "refresh_token"
        })
      }
    );

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      throw new Error("Google access token refresh failed");
    }

    // Recheck availability immediately before event creation.
    const freeBusyResponse = await fetch(
      "https://www.googleapis.com/calendar/v3/freeBusy",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          timeMin: startDate.toISOString(),
          timeMax: endDate.toISOString(),
          timeZone: TIME_ZONE,
          items: [{ id: "primary" }]
        })
      }
    );

    const freeBusy = await freeBusyResponse.json();

    if (!freeBusyResponse.ok) {
      throw new Error("Google Calendar availability check failed");
    }

    const busy = freeBusy.calendars?.primary?.busy || [];

    if (busy.length > 0) {
      throw new Error("This slot is no longer available");
    }

    // Create a Google Calendar event with a Meet conference.
    const eventResponse = await fetch(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          summary: `Finedge Counselling - ${full_name.trim()}`,
          description:
            `Programme: ${programme.trim()}\n` +
            `Qualification: ${qualification.trim()}\n` +
            `Career goal: ${career_goal.trim()}\n` +
            `Candidate mobile: ${mobile.trim()}\n` +
            `Candidate email: ${email.trim()}\n` +
            `Booking reference: ${bookingId}`,
          start: {
            dateTime: startDate.toISOString(),
            timeZone: TIME_ZONE
          },
          end: {
            dateTime: endDate.toISOString(),
            timeZone: TIME_ZONE
          },
          attendees: [
            { email: email.trim().toLowerCase() }
          ],
          conferenceData: {
            createRequest: {
              requestId: crypto.randomUUID(),
              conferenceSolutionKey: {
                type: "hangoutsMeet"
              }
            }
          }
        })
      }
    );

    const event = await eventResponse.json();

    if (!eventResponse.ok || !event.id) {
      console.error(
        "Google event creation failed:",
        event.error?.message
      );

      throw new Error("Could not create Google Calendar appointment");
    }

    eventId = event.id;

    const meetLink =
      event.hangoutLink ||
      event.conferenceData?.entryPoints?.find(
        item => item.entryPointType === "video"
      )?.uri ||
      null;

    if (!meetLink) {
      throw new Error("Google Meet link was not generated");
    }

    // Confirm the booking in Supabase.
    const confirmation = await fetch(
      `${base}/counselling_bookings?id=eq.${encodeURIComponent(bookingId)}`,
      {
        method: "PATCH",
        headers: {
          ...headers,
          Prefer: "return=minimal"
        },
        body: JSON.stringify({
          google_event_id: eventId,
          google_meet_link: meetLink,
          booking_status: "confirmed"
        })
      }
    );

    if (!confirmation.ok) {
      throw new Error("Could not confirm booking in database");
    }

    // Prepare appointment date and time for both notifications.
    const appointmentDate = new Intl.DateTimeFormat("en-IN", {
      timeZone: TIME_ZONE,
      day: "numeric",
      month: "long",
      year: "numeric"
    }).format(startDate);

    const appointmentTime = new Intl.DateTimeFormat("en-IN", {
      timeZone: TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    }).format(startDate);

    // Send WhatsApp confirmation independently.
    try {
      const digits = mobile.replace(/\D/g, "");

      const destination =
        digits.length === 10 ? `+91${digits}` : `+${digits}`;

      const whatsappResponse = await fetch(
        "https://backend.aisensy.com/campaign/t1/api/v2",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            apiKey: process.env.AISENSY_API_KEY,
            campaignName: "FINEDGE_COUNSELLING_CONFIRMATION",
            destination,
            userName: full_name.trim(),
            source: "Finedge Website Counselling",
            templateParams: [
              full_name.trim(),
              programme.trim(),
              appointmentDate,
              appointmentTime,
              meetLink
            ]
          })
        }
      );

      if (!whatsappResponse.ok) {
        console.error(
          "WhatsApp notification failed:",
          whatsappResponse.status,
          await whatsappResponse.text()
        );
      }
    } catch (whatsappError) {
      console.error(
        "WhatsApp notification error:",
        whatsappError.message
      );
    }

    // Send candidate email confirmation independently.
    try {
      const transporter = nodemailer.createTransport({
        host: "smtpout.secureserver.net",
       port: 465,
secure: true,
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS
        }
      });

      await transporter.sendMail({
        from: `"Finedge Training Institute" <${process.env.EMAIL_USER}>`,
        to: email.trim(),
        subject: "Your Finedge Counselling Appointment is Confirmed",
        text:
          `Dear ${full_name.trim()},\n\n` +
          `Your Finedge counselling appointment is confirmed.\n\n` +
          `Programme: ${programme.trim()}\n` +
          `Date: ${appointmentDate}\n` +
          `Time: ${appointmentTime} IST\n` +
          `Google Meet: ${meetLink}\n\n` +
          `Please join using the Google Meet link at your scheduled time.\n\n` +
          `Regards,\nFinedge Training Institute`
      });
    } catch (emailError) {
      console.error(
        "Email notification error:",
        emailError.message
      );
    }

    return res.status(201).json({
      success: true,
      message: "Your Finedge counselling appointment is confirmed.",
      booking_id: bookingId,
      appointment_start: startDate.toISOString(),
      appointment_end: endDate.toISOString(),
      time_zone: TIME_ZONE,
      google_meet_link: meetLink
    });

  } catch (error) {
    console.error("Counselling booking error:", error.message);

    // Best-effort cleanup if the booking process fails.
    if (eventId) {
      try {
        const tokenResponse = await fetch(
          "https://oauth2.googleapis.com/token",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded"
            },
            body: new URLSearchParams({
              client_id: GOOGLE_CLIENT_ID,
              client_secret: GOOGLE_CLIENT_SECRET,
              refresh_token: (await fetch(
                `${base}/google_calendar_credentials?id=eq.1&select=refresh_token`,
                { headers }
              ).then(r => r.json()))[0].refresh_token,
              grant_type: "refresh_token"
            })
          }
        );

        const tokenData = await tokenResponse.json();

        if (tokenData.access_token) {
          await fetch(
            `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
            {
              method: "DELETE",
              headers: {
                Authorization: `Bearer ${tokenData.access_token}`
              }
            }
          );
        }
      } catch (cleanupError) {
        console.error(
          "Calendar cleanup failed:",
          cleanupError.message
        );
      }
    }

    if (bookingId) {
      try {
        await fetch(
          `${base}/counselling_bookings?id=eq.${encodeURIComponent(bookingId)}`,
          {
            method: "DELETE",
            headers
          }
        );
      } catch (cleanupError) {
        console.error(
          "Reservation cleanup failed:",
          cleanupError.message
        );
      }
    }

    return res.status(500).json({
      error: "We could not complete your booking. Please try another slot or contact Finedge."
    });
  }
};
