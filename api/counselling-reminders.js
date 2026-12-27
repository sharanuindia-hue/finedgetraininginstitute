// api/counselling-reminders.js
import crypto from "node:crypto";
import nodemailer from "nodemailer";

const TEAM_EMAILS = [
  "info@finedgetraininginstitute.com",
  "coordinator@finedgetraininginstitute.com",
  "gunjan.verma@finedgetraininginstitute.com",
  "pushpa.teenapur@finedgetraininginstitute.com"
];

const OFFSETS = {
  "24_hours": 1440,
  "1_hour": 60,
  "10_minutes": 10
};

const MINUTE = 60000;
const GRACE = 5 * MINUTE;
const BATCH = 8;

const BOOKINGS = "counselling_bookings";
const DELIVERIES = "counselling_reminder_deliveries";

const FIELDS = "id,full_name,mobile,email,programme,appointment_start,booking_status,google_meet_link,counselling_payment_ref,reminder_schedule_from,whatsapp_reminders_opt_in";

const UNIQUE = "booking_id,appointment_start,reminder_type,channel,recipient";

const iso = t => new Date(t).toISOString();
const ms = t => Date.parse(t);

const reply = (body, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store" }
});

function phone(value) {
  const s = String(value || "").trim();
  const d = s.replace(/\D/g, "");
  const e = s.startsWith("+")
    ? "+" + d
    : d.length === 10
    ? "+91" + d
    : "+" + d;

  return /^\+[1-9]\d{7,14}$/.test(e) ? e : "";
}

function mail(value) {
  const s = String(value || "").trim().toLowerCase();
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(s) ? s : "";
}

function validMeet(value) {
  try {
    const u = new URL(value);

    return u.origin === "https://meet.google.com" &&
      /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?$/.test(u.pathname);

  } catch {
    return false;
  }
}

function authorized(request) {
  const secret = process.env.COUNSELLING_CRON_SECRET || "";

  if (secret.length < 32) return false;

  const expected = "Bearer " + secret;
  const actual = request.headers.get("authorization") || "";
  const hash = v => crypto.createHash("sha256").update(v).digest();

  return crypto.timingSafeEqual(hash(actual), hash(expected));
}

function configuration() {
  const e = process.env;

  for (const key of [
    "SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "EMAIL_USER",
    "EMAIL_PASS",
    "AISENSY_API_KEY",
    "COUNSELLING_TEAM_WHATSAPP"
  ]) {
    if (!e[key]) {
      throw new Error("Missing server configuration: " + key);
    }
  }

  const phones = [
    ...new Set(
      e.COUNSELLING_TEAM_WHATSAPP.split(",").map(phone)
    )
  ];

  if (
    !phones.length ||
    phones.includes("") ||
    phones.includes("+918431305295")
  ) {
    throw new Error("Invalid team WhatsApp configuration");
  }

  return {
    phones,
    transporter: nodemailer.createTransport({
      host: "smtpout.secureserver.net",
      port: 465,
      secure: true,
      auth: {
        user: e.EMAIL_USER,
        pass: e.EMAIL_PASS
      },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000
    })
  };
}

async function db(
  table,
  query = {},
  method = "GET",
  body,
  prefer = "return=representation"
) {
  const url = new URL(
    process.env.SUPABASE_URL.replace(/\/$/, "") +
    "/rest/v1/" +
    table
  );

  for (const [k, v] of Object.entries(query)) {
    url.searchParams.set(k, v);
  }

  const key = process.env.SUPABASE_SECRET_KEY;

  const r = await fetch(url, {
    method,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: prefer
    },
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(8000)
  });

  if (!r.ok) {
    throw new Error("Database request failed: " + r.status);
  }

  const raw = await r.text();

  return raw ? JSON.parse(raw) : [];
}

function makeJobs(b, type, scheduledAt, phones) {
  const jobs = [];

  const add = (recipient_type, channel, recipient) => {
    if (recipient) {
      jobs.push({
        booking_id: b.id,
        appointment_start: b.appointment_start,
        reminder_type: type,
        recipient_type,
        channel,
        recipient,
        scheduled_at: iso(scheduledAt),
        status: "pending"
      });
    }
  };

  if (type === "confirmation") {

    // Existing booking code already sends candidate
    // confirmations and internal email confirmations.
    // Only add the new internal WhatsApp confirmation.

    if (b.counselling_payment_ref) {
      for (const p of phones) {
        add("team", "whatsapp", p);
      }
    }

  } else {

    add("candidate", "email", mail(b.email));

    if (b.whatsapp_reminders_opt_in === true) {
      add("candidate", "whatsapp", phone(b.mobile));
    }

    for (const e of TEAM_EMAILS) {
      add("team", "email", e);
    }

    for (const p of phones) {
      add("team", "whatsapp", p);
    }
  }

  return jobs;
}

async function prepare(phones, now) {

  const base = {
    select: FIELDS,
    booking_status: "eq.confirmed",
    reminder_schedule_from: "not.is.null"
  };

  const windows = await Promise.all([

    db(BOOKINGS, {
      ...base,
      appointment_start: "gt." + iso(now),
      and:
        "(reminder_schedule_from.gte." +
        iso(now - GRACE) +
        ",reminder_schedule_from.lte." +
        iso(now) +
        ")",
      limit: "1000"
    }),

    ...Object.values(OFFSETS).map(offset =>
      db(BOOKINGS, {
        ...base,
        and:
          "(appointment_start.gte." +
          iso(now + offset * MINUTE - GRACE) +
          ",appointment_start.lte." +
          iso(now + offset * MINUTE) +
          ")",
        order: "appointment_start.asc",
        limit: "1000"
      })
    )
  ]);

  const jobs = [];
  const types = [
    "confirmation",
    ...Object.keys(OFFSETS)
  ];

  for (let i = 0; i < types.length; i++) {

    const type = types[i];

    for (const b of windows[i]) {

      const start = ms(b.appointment_start);
      const from = ms(b.reminder_schedule_from);

      const due = type === "confirmation"
        ? from
        : start - OFFSETS[type] * MINUTE;

      if (
        !validMeet(b.google_meet_link) ||
        !Number.isFinite(from) ||
        start <= now ||
        from > due ||
        due < now - GRACE ||
        due > now
      ) {
        continue;
      }

      jobs.push(...makeJobs(b, type, due, phones));
    }
  }

  for (let i = 0; i < jobs.length; i += 100) {

    await db(
      DELIVERIES,
      { on_conflict: UNIQUE },
      "POST",
      jobs.slice(i, i + 100),
      "resolution=ignore-duplicates,return=minimal"
    );
  }

  return jobs.length;
}

const isCurrent = (d, b, phones) => {

  if (
    !b ||
    b.booking_status !== "confirmed" ||
    !validMeet(b.google_meet_link) ||
    ms(b.appointment_start) !== ms(d.appointment_start) ||
    ms(b.appointment_start) <= Date.now() ||
    !Number.isFinite(ms(b.reminder_schedule_from)) ||
    ms(b.reminder_schedule_from) > ms(d.scheduled_at)
  ) {
    return false;
  }

  if (d.recipient_type === "team") {
    return d.channel === "email"
      ? TEAM_EMAILS.includes(d.recipient)
      : phones.includes(d.recipient);
  }

  return d.channel === "email"
    ? mail(b.email) === d.recipient
    : b.whatsapp_reminders_opt_in === true &&
      phone(b.mobile) === d.recipient;
};

function details(b) {

  const d = new Date(b.appointment_start);

  const date = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric"
  }).format(d);

  const time = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(d);

  const clean = v =>
    String(v || "").replace(/\s+/g, " ").trim();

  return {
    date,
    time,
    name: clean(b.full_name),
    programme: clean(b.programme),
    mobile: clean(b.mobile),
    link: b.google_meet_link
  };
}

async function send(d, b, transporter) {

  const {
    date,
    time,
    name,
    programme,
    mobile,
    link
  } = details(b);

  const team = d.recipient_type === "team";

  if (d.channel === "email") {

    const result = await transporter.sendMail({

      from:
        '"Finedge Training Institute" <' +
        process.env.EMAIL_USER +
        '>',

      to: d.recipient,

      subject: team
        ? "Upcoming Finedge counselling session"
        : "Your Finedge counselling reminder",

      text:
        (team
          ? "Upcoming confirmed counselling session.\n\nCandidate: " +
            name +
            "\nMobile: " +
            mobile +
            "\nEmail: " +
            b.email

          : "Dear " +
            name +
            ",\n\nThis is a reminder for your scheduled career counselling session.") +

        "\n\nProgramme: " + programme +
        "\nDate: " + date +
        "\nTime: " + time +
        " IST\nGoogle Meet: " + link +
        "\n\nPlease be available at the scheduled time." +
        "\n\nTeam Finedge"
    });

    if (
      !Array.isArray(result.accepted) ||
      result.accepted.length !== 1
    ) {
      throw new Error("SMTP did not accept recipient");
    }

    return typeof result.messageId === "string"
      ? result.messageId
      : null;
  }

  const campaignName = team
    ? (
      d.reminder_type === "confirmation"
        ? "FINEDGE_TEAM_COUNSELLING_CONFIRMATION"
        : "FINEDGE_TEAM_COUNSELLING_REMINDER"
    )
    : "FINEDGE_COUNSELLING_REMINDER";

  const response = await fetch(
    "https://backend.aisensy.com/campaign/t1/api/v2",
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify({
        apiKey: process.env.AISENSY_API_KEY,
        campaignName,
        destination: d.recipient,
        userName: team ? "Finedge Team" : name,

        templateParams: team
          ? [name, mobile, programme, date, time, link]
          : [name, programme, date, time, link]
      }),

      signal: AbortSignal.timeout(10000)
    }
  );

  let result;

  try {
    result = await response.json();
  } catch {
    result = null;
  }

  if (
    response.status !== 200 ||
    !result ||
    result.success === false ||
    result.status === false ||
    /^(failed|error|failure)$/i.test(
      String(result.status || "")
    )
  ) {
    throw new Error(
      "AiSensy acceptance not confirmed: " + response.status
    );
  }

  const id =
    result.messageId ||
    result.message_id ||
    result.data?.messageId;

  return typeof id === "string" ? id : null;
}

async function finish(d, status, extra = {}) {

  await db(
    DELIVERIES,
    {
      id: "eq." + d.id,
      status: "eq.processing"
    },
    "PATCH",
    {
      status,
      updated_at: iso(Date.now()),
      ...extra
    },
    "return=minimal"
  );
}

async function dispatch(d, config) {

  const claimed = await db(
    DELIVERIES,
    {
      id: "eq." + d.id,
      status: "eq.pending"
    },
    "PATCH",
    {
      status: "processing",
      attempts: 1,
      updated_at: iso(Date.now())
    }
  );

  if (!claimed.length) {
    return "already_claimed";
  }

  let providerStarted = false;
  let accepted = false;

  try {

    const [booking] = await db(BOOKINGS, {
      id: "eq." + d.booking_id,
      select: FIELDS
    });

    if (
      ms(d.scheduled_at) < Date.now() - GRACE ||
      !isCurrent(d, booking, config.phones)
    ) {

      await finish(d, "skipped", {
        last_error: "Expired, changed or no longer eligible"
      });

      return "skipped";
    }

    providerStarted = true;

    const messageId = await send(
      d,
      booking,
      config.transporter
    );

    accepted = true;

    await finish(d, "sent", {
      sent_at: iso(Date.now()),
      provider_message_id: messageId
    });

    return "sent";

  } catch {

    if (accepted) {
      console.error(
        "Counselling reminder accepted but log update failed"
      );

      return "review";
    }

    try {

      if (providerStarted) {

        await finish(d, "failed", {
          last_error:
            "Provider acceptance unconfirmed; review before retry"
        });

      } else {

        await finish(d, "pending", {
          last_error: "Pre-send verification unavailable"
        });
      }

    } catch {

      console.error(
        "Counselling reminder log update failed"
      );
    }

    return "failed";
  }
}

export default {

  async fetch(request) {

    if (request.method !== "POST") {
      return reply(
        { error: "Method not allowed" },
        405
      );
    }

    if (!authorized(request)) {
      return reply(
        { error: "Unauthorized" },
        401
      );
    }

    try {

      const config = configuration();

      // Readiness check: no messages are sent.

      if (
        new URL(request.url).searchParams.get("check") === "1"
      ) {

        await db(BOOKINGS, {
          select: FIELDS,
          limit: "0"
        });

        await db(DELIVERIES, {
          select: "id,status,scheduled_at",
          limit: "0"
        });

        return reply({
          ok: true,
          enabled:
            process.env.COUNSELLING_REMINDERS_ENABLED === "true",
          mode: "readiness_check"
        });
      }

      // Reminders remain disabled until explicitly enabled.

      if (
        process.env.COUNSELLING_REMINDERS_ENABLED !== "true"
      ) {

        return reply({
          ok: true,
          enabled: false,
          sent: 0
        });
      }

      const now = Date.now();

      await db(
        DELIVERIES,
        {
          status: "eq.pending",
          scheduled_at: "lt." + iso(now - GRACE)
        },
        "PATCH",
        {
          status: "skipped",
          updated_at: iso(now),
          last_error: "Reminder window elapsed"
        },
        "return=minimal"
      );

      const candidates = await prepare(
        config.phones,
        now
      );

      const due = await db(DELIVERIES, {

        status: "eq.pending",

        and:
          "(scheduled_at.gte." +
          iso(now - GRACE) +
          ",scheduled_at.lte." +
          iso(now) +
          ")",

        order: "scheduled_at.asc,id.asc",

        limit: String(BATCH)
      });

      const outcomes = await Promise.allSettled(
        due.map(d => dispatch(d, config))
      );

      const counts = {};

      for (const item of outcomes) {

        const key = item.status === "fulfilled"
          ? item.value
          : "error";

        counts[key] = (counts[key] || 0) + 1;
      }

      return reply({
        ok: true,
        prepared: candidates,
        processed: due.length,
        outcomes: counts
      });

    } catch {

      console.error(
        "Counselling reminder worker failed"
      );

      return reply(
        { error: "Reminder worker unavailable" },
        503
      );
    }
  }
};
