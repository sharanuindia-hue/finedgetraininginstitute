// Uses Vercel's web-standard Request handler
// for secure Razorpay webhook verification.

import payment from "../lib/counselling-payment.cjs";

export default { fetch: payment.handle };
