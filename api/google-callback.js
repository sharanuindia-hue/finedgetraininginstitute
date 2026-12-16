
module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).send("Method not allowed");
  }

  const { code, state, error } = req.query;

  const cookies = (req.headers.cookie || "").split(";").map(v => v.trim());
  const stateCookie = cookies.find(v => v.startsWith("google_oauth_state="));
  const savedState = stateCookie
    ? stateCookie.substring("google_oauth_state=".length)
    : "";

  res.setHeader("Set-Cookie",
    "google_oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0"
  );

  if (error) {
    return res.status(400).send("Google authorization was cancelled.");
  }

  if (!code || !state || !savedState || state !== savedState) {
    return res.status(400).send("Invalid OAuth state. Please try again.");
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
    return res.status(500).send("Server configuration is incomplete.");
  }

  try {
    const tokenResponse = await fetch(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: GOOGLE_REDIRECT_URI,
          grant_type: "authorization_code"
        })
      }
    );

    const tokens = await tokenResponse.json();

    if (!tokenResponse.ok) {
      console.error("Google token exchange failed:", tokens.error);
      return res.status(400).send("Google token exchange failed.");
    }

    if (!tokens.refresh_token) {
      return res.status(400).send(
        "Google did not return a refresh token. Please revoke previous access and authorize again."
      );
    }

    const databaseResponse = await fetch(
      `${SUPABASE_URL}/rest/v1/google_calendar_credentials?on_conflict=id`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_SECRET_KEY,
          "Authorization": `Bearer ${SUPABASE_SECRET_KEY}`,
          "Prefer": "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          id: 1,
          refresh_token: tokens.refresh_token,
          updated_at: new Date().toISOString()
        })
      }
    );

    if (!databaseResponse.ok) {
      console.error(
        "Supabase credential storage failed:",
        databaseResponse.status
      );
      return res.status(500).send(
        "Google authorized, but secure token storage failed."
      );
    }

    return res.status(200).send(
      "Google Calendar authorization completed successfully. You may close this page."
    );

  } catch (err) {
    console.error("Google callback error:", err.message);
    return res.status(500).send("Authorization failed. Please check server logs.");
  }
};
