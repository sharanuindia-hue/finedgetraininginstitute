
const nodemailer = require("nodemailer");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { EMAIL_USER, EMAIL_PASS, EMAIL_TEST_TOKEN } = process.env;

  if (!EMAIL_USER || !EMAIL_PASS || !EMAIL_TEST_TOKEN) {
    return res.status(500).json({
      error: "Email test configuration is incomplete"
    });
  }

  const suppliedToken = req.headers["x-test-email-token"];

  if (
    typeof suppliedToken !== "string" ||
    suppliedToken !== EMAIL_TEST_TOKEN
  ) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: "smtp.titan.email",
      port: 587,
      secure: false,
      auth: {
        user: EMAIL_USER,
        pass: EMAIL_PASS
      }
    });

    await transporter.sendMail({
      from: `"Finedge Training Institute" <${EMAIL_USER}>`,
      to: EMAIL_USER,
      subject: "Finedge SMTP Test",
      text: "Finedge website SMTP test completed successfully."
    });

    return res.status(200).json({
      success: true,
      message: "Test email sent successfully."
    });
  } catch (error) {
    console.error("SMTP test failed:", error.message);

    return res.status(500).json({
      success: false,
      error: "SMTP test failed. Check Vercel runtime logs."
    });
  }
};
