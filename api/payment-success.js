import crypto from "crypto";
import Razorpay from "razorpay";

const readToken = (token, secret) => {
  if (typeof token !== "string" || token.length > 8000) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !/^[a-f0-9]{64}$/i.test(parts[1])) return null;
  const [payload, signature] = parts;
  const expected = crypto.createHmac("sha256", secret)
    .update("finedge-admission-v1:" + payload).digest("hex");
  if (!crypto.timingSafeEqual(Buffer.from(expected,"hex"), Buffer.from(signature,"hex"))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload,"base64url").toString());
    return data.reference && data.email && data.utm ? data : null;
  } catch { return null; }
};

async function sendEmail(key, to, subject, text, paymentId) {
  const result = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + process.env.RESEND_API_KEY,
      "Content-Type": "application/json",
      "Idempotency-Key": key + "/" + paymentId
    },
    body: JSON.stringify({
      from: "FinEdge <info@finedgetraininginstitute.com>",
      to: [to], subject, text
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (!result.ok) throw Error("Email notification failed");
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store");

  if (req.method !== "POST") {
    return res.status(405).json({success:false});
  }

  const {
    paymentToken,
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature
  } = req.body || {};

  if (
    !/^order_[a-zA-Z0-9]+$/.test(razorpay_order_id||"") ||
    !/^pay_[a-zA-Z0-9]+$/.test(razorpay_payment_id||"") ||
    !/^[a-f0-9]{64}$/i.test(razorpay_signature||"")
  ) {
    return res.status(400).json({
      success:false,
      error:"Invalid payment details"
    });
  }

  try {

    const secret = process.env.RAZORPAY_KEY_SECRET;
    const key = process.env.RAZORPAY_KEY_ID;

    if (!secret || !key) {
      return res.status(503).json({success:false});
    }

    const admission = readToken(paymentToken,secret);

    if (!admission) {
      return res.status(400).json({
        success:false,
        error:"Invalid admission token"
      });
    }

    const razorpay = new Razorpay({
      key_id:key,
      key_secret:secret
    });

    const payment = await razorpay.payments.fetch(
      razorpay_payment_id
    );

    if (!payment.order_id || payment.order_id !== razorpay_order_id) {
      return res.status(400).json({
        success:false,
        error:"Order mismatch"
      });
    }

    const order = await razorpay.orders.fetch(payment.order_id);

    const expected = crypto
      .createHmac("sha256",secret)
      .update(order.id+"|"+payment.id)
      .digest("hex");

    if (!crypto.timingSafeEqual(
      Buffer.from(expected,"hex"),
      Buffer.from(razorpay_signature,"hex")
    )) {
      return res.status(400).json({
        success:false,
        error:"Invalid payment signature"
      });
    }

    const notes = order.notes || {};

    const tokenHash = crypto
      .createHash("sha256")
      .update(paymentToken)
      .digest("hex");

    if (
      order.id !== razorpay_order_id ||
      notes.application_reference !== admission.reference ||
      notes.token_hash !== tokenHash
    ) {
      return res.status(400).json({
        success:false,
        error:"Admission payment mismatch"
      });
    }

    if (
      payment.status !== "captured" ||
      order.status !== "paid"
    ) {
      return res.status(409).json({
        success:false,
        pending:true,
        error:"Payment confirmation pending"
      });
    }

    const base = Number(notes.base_amount);
    const gst = Number(notes.gst_amount);

    if (
      !Number.isSafeInteger(base) ||
      base <= 0 ||
      gst !== Math.round(base*.18) ||
      payment.currency !== "INR" ||
      order.currency !== "INR" ||
      payment.amount !== order.amount ||
      payment.amount !== (base+gst)*100 ||
      payment.amount_refunded > 0
    ) {
      return res.status(400).json({
        success:false,
        error:"Payment amount mismatch"
      });
    }

    const amount = payment.amount/100;

    const common = [
      "Application reference: "+admission.reference,
      "Programme: "+admission.interest,
      "Base fee: INR "+base,
      "GST: INR "+gst,
      "Amount received: INR "+amount,
      "Payment ID: "+payment.id,
      "Order ID: "+order.id,
      "Status: Verified payment; admission and any remaining balance subject to confirmation."
    ].join("\n");

    const admin = [
      "New verified admission payment",
      "Student: "+admission.name,
      "Email: "+admission.email,
      "Phone: "+admission.phone,
      common,
      ...["source","medium","campaign","content","term"]
        .map(k=>"utm_"+k+": "+(notes["utm_"+k]||"-"))
    ].join("\n");

    const candidate =
      "Dear "+admission.name+
      ",\n\nWe have verified your payment.\n\n"+
      common+
      "\n\nRegards,\nFinedge Admissions Team";

    const results = await Promise.allSettled([

      sendEmail(
        "admission-payment-admin",
        "info@finedgetraininginstitute.com",
        "Verified admission payment - "+payment.id,
        admin,
        payment.id
      ),

      sendEmail(
        "admission-payment-student",
        admission.email,
        "Finedge payment received - "+payment.id,
        candidate,
        payment.id
      )

    ]);

    const notificationsSent = results.every(
      x => x.status === "fulfilled"
    );

    return res.status(200).json({
      success:true,
      verified:true,
      reference:admission.reference,
      paymentId:payment.id,
      orderId:order.id,
      amount,
      currency:"INR",
      notificationsSent
    });

  } catch {

    console.error("ADMISSION PAYMENT CONFIRMATION ERROR");

    return res.status(503).json({
      success:false,
      error:"Payment verification unavailable. Do not pay again until checked."
    });

  }
}
