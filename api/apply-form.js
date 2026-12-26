import { Resend } from "resend";
import crypto from "crypto";

const resend = new Resend(process.env.RESEND_API_KEY);

const clean = (value, max = 150) =>
  String(value ?? "").trim().slice(0, max);

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({ success: false });
  }

  try {

    const d = req.body || {};

    const required = [
      "name",
      "email",
      "phone",
      "dob",
      "gender",
      "nationality",
      "institution",
      "year_of_passing",
      "preferred_batch",
      "interest"
    ];

    if (
      required.some(key => !clean(d[key])) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
        clean(d.email, 254)
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Missing or invalid required fields"
      });
    }

    const secret = process.env.RAZORPAY_KEY_SECRET;

    if (!secret) {
      return res.status(503).json({
        success: false,
        message: "Admission service unavailable"
      });
    }

    /* APPLICATION REFERENCE */

    const reference = "FE-" +
      new Date().getUTCFullYear() + "-" +
      crypto.randomUUID().toUpperCase();

    /* UTM TRACKING */

    const utm = {
      source: clean(d.utm_source) || "direct",
      medium: clean(d.utm_medium) || "-",
      campaign: clean(d.utm_campaign) || "-",
      content: clean(d.utm_content) || "-",
      term: clean(d.utm_term) || "-"
    };

    /* SIGNED PAYMENT TOKEN */

    const paymentData = {
      reference,
      name: clean(d.name, 120),
      email: clean(d.email, 254).toLowerCase(),
      phone: clean(d.phone, 20),
      interest: clean(d.interest),
      preferred_batch: clean(d.preferred_batch),
      utm,
      exp: Date.now() + 86400000
    };

    const payload = Buffer
      .from(JSON.stringify(paymentData))
      .toString("base64url");

    const signature = crypto
      .createHmac("sha256", secret)
      .update("finedge-admission-v1:" + payload)
      .digest("hex");

    const paymentToken = payload + "." + signature;

    const h = escapeHtml;

    /* ADMIN EMAIL */

    const adminMail = await resend.emails.send({

      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: ["info@finedgetraininginstitute.com"],
      subject: `New Admission Application - ${reference}`,

      html: `
        <h3>Admission Application</h3>

        <p><b>Application Reference:</b> ${h(reference)}</p>
        <p><b>Status:</b> Application Received – Payment Pending</p>

        <h4>Personal Information</h4>
        <p><b>Name:</b> ${h(d.name)}</p>
        <p><b>DOB:</b> ${h(d.dob)}</p>
        <p><b>Gender:</b> ${h(d.gender)}</p>
        <p><b>Nationality:</b> ${h(d.nationality)}</p>
        <p><b>Phone:</b> ${h(d.phone)}</p>
        <p><b>Email:</b> ${h(d.email)}</p>

        <h4>Address</h4>
        <p><b>Current:</b> ${h(d.current_address)}</p>
        <p><b>Permanent:</b> ${h(d.permanent_address || "Same as current")}</p>

        <h4>Parent / Guardian</h4>
        <p><b>Name:</b> ${h(d.parent_name || "-")}</p>
        <p><b>Relationship:</b> ${h(d.parent_relationship || "-")}</p>

        <h4>Education</h4>
        <p><b>Institution:</b> ${h(d.institution)}</p>
        <p><b>Year of Passing:</b> ${h(d.year_of_passing)}</p>
        <p><b>Marks:</b> ${h(d.marks || "-")}</p>

        <h4>Programme Details</h4>
        <p><b>Course:</b> ${h(d.interest)}</p>
        <p><b>Preferred Batch:</b> ${h(d.preferred_batch)}</p>
        <p><b>Duration:</b> ${h(d.duration || "-")}</p>
        <p><b>Course Fee:</b> ${h(d.course_fee || "-")}</p>
        <p><b>Net Payable:</b> ${h(d.net_payable || "-")}</p>

        <h4>Admission Source Tracking</h4>
        <p><b>Source:</b> ${h(utm.source)}</p>
        <p><b>Medium:</b> ${h(utm.medium)}</p>
        <p><b>Campaign:</b> ${h(utm.campaign)}</p>
        <p><b>Content:</b> ${h(utm.content)}</p>
        <p><b>Term:</b> ${h(utm.term)}</p>
      `
    });

    if (adminMail.error) {
      throw new Error("Admin notification failed");
    }

    /* STUDENT CONFIRMATION EMAIL */

    try {
      const studentMail = await resend.emails.send({

        from: "FinEdge <info@finedgetraininginstitute.com>",
        to: [paymentData.email],
        subject: "Application Received – FinEdge Training Institute",

        html: `
          <p>Dear ${h(d.name)},</p>

          <p>Thank you for submitting your admission application.</p>

          <p><b>Application Reference:</b> ${h(reference)}</p>
          <p><b>Course:</b> ${h(d.interest)}</p>
          <p><b>Preferred Batch:</b> ${h(d.preferred_batch)}</p>

          <p>Please proceed with your agreed fee payment.</p>

          <p>Regards,<br>FinEdge Admissions Team</p>
        `
      });

      if (studentMail.error) {
        console.error("Student notification failed");
      }

    } catch {
      console.error("Student notification failed");
    }

    return res.status(200).json({
      success: true,
      reference,
      paymentToken
    });

  } catch (err) {

    console.error("APPLY FORM ERROR");

    return res.status(500).json({
      success: false
    });

  }
}
