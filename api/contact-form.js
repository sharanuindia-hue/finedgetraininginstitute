
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      message: "Method not allowed"
    });
  }

  try {
    const { name, email, phone, message, program, source } = req.body;

    if (!name || !email || !phone || !message) {
      return res.status(400).json({
        success: false,
        message: "Missing fields"
      });
    }

    // ADMIN EMAIL
    await resend.emails.send({
      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: ["info@finedgetraininginstitute.com"],
      reply_to: email,
      subject: "New Contact Form Submission",
      html: `
        <h3>Contact Details</h3>
        <p><b>Name:</b> ${name}</p>
        <p><b>Email:</b> ${email}</p>
        <p><b>Phone:</b> ${phone}</p>
        <p><b>Program:</b> ${program || "-"}</p>
        <p><b>Source:</b> ${source || "Website Enquiry"}</p>
        <p><b>Message:</b> ${message}</p>
      `
    });

    // USER CONFIRMATION EMAIL
    await resend.emails.send({
      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: [email],
      subject: "Application Received – FinEdge Training Institute",
      html: `
        <p>Dear ${name},</p>
        <p>Thank you for contacting <b>FinEdge Training Institute</b>.</p>
        <p>We have received your enquiry${program ? ` for <b>${program}</b>` : ""}.</p>
        <p>Our team will get in touch with you shortly.</p>
        <br>
        <p>Warm regards,<br>
        <b>FinEdge Training Institute</b><br>
        (A Unit of FinCareer Edtech Technologies Pvt. Ltd.)</p>
      `
    });

    // TELECRM INTEGRATION
    try {
      const token = process.env.TELECRM_WEBSITE_API_TOKEN;

      if (!token) {
        throw new Error("TeleCRM website token is missing");
      }

      const crmResponse = await fetch(
        "https://next-api.telecrm.in/enterprise/6ac8e9112258f1f88c410b7b/autoupdatelead",
        {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            fields: {
              name,
              phone,
              email,
              ...(program ? { program_interested_in: program } : {})
            }
          })
        }
      );

      const crmResult = await crmResponse.json();

      if (!crmResponse.ok ||
          !["Created", "Updated"].includes(crmResult.status)) {
        throw new Error(
          crmResult.errorMessage || `TeleCRM HTTP ${crmResponse.status}`
        );
      }

      console.log("TeleCRM contact lead:", crmResult.status);

    } catch (crmError) {
      console.error("TELECRM CONTACT ERROR:", crmError.message);
    }

    return res.status(200).json({ success: true });

  } catch (err) {
    console.error("CONTACT FORM ERROR:", err);

    return res.status(500).json({
      success: false,
      message: "Internal server error"
    });
  }
}
