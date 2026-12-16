
const TIME_ZONE = "Asia/Kolkata";
const SLOT_MINUTES = 20;
const OPEN_HOUR = 10;
const CLOSE_HOUR = 19;

function istToISO(date, hour, minute) {
  const [year, month, day] = date.split("-").map(Number);

  return new Date(
    Date.UTC(year, month - 1, day, hour, minute) - 330 * 60000
  ).toISOString();
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const date = String(req.query.date || "");

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({
      error: "Please provide date as YYYY-MM-DD"
    });
  }

  const parsedDate = new Date(`${date}T00:00:00Z`);

  if (
    Number.isNaN(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== date
  ) {
    return res.status(400).json({
      error: "Invalid date"
    });
  }

  const day = parsedDate.getUTCDay();

  if (day === 0) {
    return res.status(200).json({
      date,
      timeZone: TIME_ZONE,
      slots: []
    });
  }

  const {
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI,
    SUPABASE_URL,
    SUPABASE_SECRET_KEY
  } = process.env;

  if (
    !GOOGLE_CLIENT_ID ||
    !GOOGLE_CLIENT_SECRET ||
    !GOOGLE_REDIRECT_URI ||
    !SUPABASE_URL ||
    !SUPABASE_SECRET_KEY
  ) {
    return res.status(500).json({
      error: "Server configuration incomplete"
    });
  }

  try {
    const dbResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/google_calendar_credentials?id=eq.1&select=refresh_token`,
      {
        headers: {
          apikey: SUPABASE_SECRET_KEY,
          Authorization: `Bearer ${SUPABASE_SECRET_KEY}`
        }
      }
    );

    if (!dbResponse.ok) {
      throw new Error("Could not retrieve calendar credentials");
    }

    const rows = await dbResponse.json();

    if (!rows.length || !rows[0].refresh_token) {
      return res.status(503).json({
        error: "Google Calendar is not connected"
      });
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
          refresh_token: rows[0].refresh_token,
          grant_type: "refresh_token"
        })
      }
    );

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      throw new Error("Google access token refresh failed");
    }

    const timeMin = istToISO(date, OPEN_HOUR, 0);
    const timeMax = istToISO(date, CLOSE_HOUR, 0);

    const freeBusyResponse = await fetch(
      "https://www.googleapis.com/calendar/v3/freeBusy",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          timeMin,
          timeMax,
          timeZone: TIME_ZONE,
          items: [{ id: "primary" }]
        })
      }
    );

    const busyData = await freeBusyResponse.json();

    if (!freeBusyResponse.ok) {
      console.error(
        "Google FreeBusy error:",
        busyData.error?.message
      );

      throw new Error(
        "Could not check Google Calendar availability"
      );
    }

    const busy = busyData.calendars?.primary?.busy || [];
    const slots = [];

    for (
      let minutes = OPEN_HOUR * 60;
      minutes + SLOT_MINUTES <= CLOSE_HOUR * 60;
      minutes += SLOT_MINUTES
    ) {
      const hour = Math.floor(minutes / 60);
      const minute = minutes % 60;

      const start = istToISO(date, hour, minute);
      const end = istToISO(
        date,
        hour,
        minute + SLOT_MINUTES
      );

      const startMs = Date.parse(start);
      const endMs = Date.parse(end);

      const isBusy = busy.some(interval =>
        startMs < Date.parse(interval.end) &&
        endMs > Date.parse(interval.start)
      );

      if (!isBusy && startMs > Date.now()) {
        slots.push({
          start,
          end,
          label:
            `${String(hour).padStart(2, "0")}:` +
            `${String(minute).padStart(2, "0")}`
        });
      }
    }

    return res.status(200).json({
      date,
      timeZone: TIME_ZONE,
      durationMinutes: SLOT_MINUTES,
      slots
    });

  } catch (error) {
    console.error(
      "Calendar availability error:",
      error.message
    );

    return res.status(500).json({
      error: "Unable to retrieve calendar availability"
    });
  }
};
