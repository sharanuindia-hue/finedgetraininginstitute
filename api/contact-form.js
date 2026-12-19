
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    };
    return entities[char];
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const { name, email, phone, message, program } = req.body || {};

    if (!name || !email || !phone || !message) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields"
      });
    }

    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safePhone = escapeHtml(phone);
    const safeMessage = escapeHtml(message);
    const safeProgram = escapeHtml(program || "-");

    /* ================= ADMIN EMAIL ================= */

    await resend.emails.send({
      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: ["info@finedgetraininginstitute.com"],
      reply_to: email,
      subject: "New Website Enquiry",
      html: `
        <h3>New Website Enquiry</h3>
        <p><b>Name:</b> ${safeName}</p>
        <p><b>Email:</b> ${safeEmail}</p>
        <p><b>Phone:</b> ${safePhone}</p>
        <p><b>Program:</b> ${safeProgram}</p>
        <p><b>Message:</b> ${safeMessage}</p>
        <p><b>Source:</b> Website Contact Form</p>
      `
    });

    /* ================= USER CONFIRMATION EMAIL ================= */

    await resend.emails.send({
      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: [email],
      subject: "Enquiry Received – Finedge Training Institute",
      html: `
        <p>Dear ${safeName},</p>
        <p>Thank you for contacting <b>Finedge Training Institute</b>.</p>
        <p>We have received your enquiry
        ${program ? `for <b>${safeProgram}</b>` : ""}.</p>
        <p>Our team will get in touch with you shortly.</p>
        <br>
        <p>Warm regards,<br>
        <b>Finedge Training Institute</b><br>
        (A Unit of FinCareer Edtech Technologies Pvt. Ltd.)</p>
      `
    });

    /* ================= TELECRM LEAD INTEGRATION ================= */

    try {
      const telecrmToken = process.env.TELECRM_WEBSITE_API_TOKEN;

      if (!telecrmToken) {
        throw new Error("TELECRM_WEBSITE_API_TOKEN is not configured");
      }

      const telecrmResponse = await fetch(
        "https://next-api.telecrm.in/enterprise/6ac8e9112258f1f88c410b7b/autoupdatelead",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${telecrmToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            fields: {
              name: String(name).trim(),
              phone: String(phone).trim(),
              email: String(email).trim()
            }
          })
        }
      );

      const telecrmResult = await telecrmResponse.text();

      if (!telecrmResponse.ok) {
        throw new Error(
          `TeleCRM HTTP ${telecrmResponse.status}: ${telecrmResult}`
        );
      }

      console.log("TeleCRM contact form response:", telecrmResult);

    } catch (telecrmError) {
      console.error("TELECRM INTEGRATION ERROR:", telecrmError.message);
    }

    return res.status(200).json({
      success: true,
      message: "Enquiry submitted successfully"
    });

  } catch (err) {
    console.error("CONTACT FORM ERROR:", err);

    return res.status(500).json({
      success: false,
      message: "Internal server error"
    });
  }
}
