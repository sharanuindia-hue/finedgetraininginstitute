
const crypto = require("crypto");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const {
    GOOGLE_CLIENT_ID,
    GOOGLE_REDIRECT_URI
  } = process.env;

  if (!GOOGLE_CLIENT_ID || !GOOGLE_REDIRECT_URI) {
    return res.status(500).json({
      error: "Google OAuth configuration is incomplete"
    });
  }

  const state = crypto.randomBytes(32).toString("hex");

  res.setHeader("Set-Cookie", [
    `google_oauth_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=600`
  ]);

  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: "code",
    scope: [
      "https://www.googleapis.com/auth/calendar.freebusy",
      "https://www.googleapis.com/auth/calendar.events.owned",
      "https://www.googleapis.com/auth/meetings.space.settings"
    ].join(" "),
    access_type: "offline",
    prompt: "consent",
    state
  });

  return res.redirect(
    302,
    "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString()
  );
};
