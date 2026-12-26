import crypto from "crypto";
import Razorpay from "razorpay";

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed"
    });
  }

  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature
  } = req.body || {};

  if (
    !/^order_[a-zA-Z0-9]+$/.test(razorpay_order_id || "") ||
    !/^pay_[a-zA-Z0-9]+$/.test(razorpay_payment_id || "") ||
    !/^[a-f0-9]{64}$/i.test(razorpay_signature || "")
  ) {
    return res.status(400).json({
      verified: false,
      error: "Invalid payment details"
    });
  }

  try {

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET
    });

    const payment = await razorpay.payments.fetch(
      razorpay_payment_id
    );

    const order = await razorpay.orders.fetch(
      payment.order_id
    );

    if (order.id !== razorpay_order_id) {
      return res.status(400).json({
        verified: false,
        error: "Payment order mismatch"
      });
    }

    const expectedSign = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(`${order.id}|${razorpay_payment_id}`)
      .digest("hex");

    const validSignature = crypto.timingSafeEqual(
      Buffer.from(expectedSign, "hex"),
      Buffer.from(razorpay_signature, "hex")
    );

    if (!validSignature) {
      return res.status(400).json({
        verified: false,
        error: "Invalid signature"
      });
    }

    if (
      payment.status !== "captured" ||
      order.status !== "paid"
    ) {
      return res.status(409).json({
        verified: false,
        pending: true,
        error: "Payment confirmation pending"
      });
    }

    if (
      payment.currency !== "INR" ||
      order.currency !== "INR" ||
      payment.amount !== order.amount ||
      payment.amount_refunded > 0
    ) {
      return res.status(400).json({
        verified: false,
        error: "Payment amount or status mismatch"
      });
    }

    return res.status(200).json({
      verified: true,
      paymentId: payment.id,
      orderId: order.id,
      amount: payment.amount / 100,
      currency: payment.currency,
      status: payment.status
    });

  } catch (err) {

    console.error("PAYMENT VERIFICATION ERROR");

    return res.status(500).json({
      verified: false,
      error: "Payment verification unavailable"
    });

  }
}
