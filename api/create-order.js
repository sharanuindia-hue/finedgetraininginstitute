import Razorpay from "razorpay";
import crypto from "crypto";

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  try {

    const {
      amount,
      baseAmount,
      paymentToken
    } = req.body || {};

    const secret = process.env.RAZORPAY_KEY_SECRET;
    const keyId = process.env.RAZORPAY_KEY_ID;

    if (!secret || !keyId) {
      return res.status(503).json({
        error: "Payment service unavailable"
      });
    }

    let totalAmount = Number(amount);
    let notes = {};
    let base = null;
    let gst = null;

    /* ADMISSION PAYMENT */

    if (paymentToken !== undefined) {

      if (
        typeof paymentToken !== "string" ||
        paymentToken.length > 8000
      ) {
        return res.status(400).json({
          error: "Invalid payment token"
        });
      }

      const parts = paymentToken.split(".");

      if (
        parts.length !== 2 ||
        !/^[a-f0-9]{64}$/i.test(parts[1])
      ) {
        return res.status(400).json({
          error: "Invalid payment token"
        });
      }

      const [payload, signature] = parts;

      const expected = crypto
        .createHmac("sha256", secret)
        .update("finedge-admission-v1:" + payload)
        .digest("hex");

      if (!crypto.timingSafeEqual(
        Buffer.from(expected, "hex"),
        Buffer.from(signature, "hex")
      )) {
        return res.status(400).json({
          error: "Invalid payment token"
        });
      }

      const admission = JSON.parse(
        Buffer.from(payload, "base64url").toString()
      );

      if (
        !admission.reference ||
        !Number.isFinite(admission.exp) ||
        Date.now() > admission.exp
      ) {
        return res.status(400).json({
          error: "Application payment session expired"
        });
      }

      base = Number(baseAmount);

      if (!Number.isSafeInteger(base) || base <= 0) {
        return res.status(400).json({
          error: "Enter a valid fee amount in rupees"
        });
      }

      gst = Math.round(base * 0.18);
      totalAmount = base + gst;

      notes = {
        application_reference: admission.reference,
        programme: admission.interest,
        base_amount: String(base),
        gst_amount: String(gst),
        utm_source: admission.utm.source,
        utm_medium: admission.utm.medium,
        utm_campaign: admission.utm.campaign,
        utm_content: admission.utm.content,
        utm_term: admission.utm.term,
        token_hash: crypto
          .createHash("sha256")
          .update(paymentToken)
          .digest("hex")
      };

    }

    /* AMOUNT VALIDATION */

    if (
      !Number.isFinite(totalAmount) ||
      totalAmount < 500 ||
      !Number.isSafeInteger(Math.round(totalAmount * 100))
    ) {
      return res.status(400).json({
        error: "Minimum payable amount is ₹500"
      });
    }

    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: secret
    });

    const order = await razorpay.orders.create({
      amount: Math.round(totalAmount * 100),
      currency: "INR",
      receipt: `FE_${crypto.randomBytes(12).toString("hex")}`,
      payment_capture: 1,
      notes
    });

    return res.status(200).json({
      ...order,
      key_id: keyId,
      base_amount: base,
      gst_amount: gst
    });

  } catch (err) {

    console.error("ORDER CREATION FAILED");

    return res.status(500).json({
      error: "Order creation failed"
    });

  }
}
