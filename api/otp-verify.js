
import redis from "../lib/redis";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).end();
  }

  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({ success: false });
    }

    // Retrieve saved OTP
    const savedOtp = await redis.get(`otp:${email}`);

    if (!savedOtp) {
      return res.json({
        success: false,
        message: "OTP expired or not found"
      });
    }

    if (savedOtp !== String(otp)) {
      return res.json({
        success: false,
        message: "Invalid OTP"
      });
    }

    // OTP is valid
    await redis.del(`otp:${email}`);

    // Retrieve candidate details saved during OTP generation
    const leadData = await redis.get(`otp-lead:${email}`);

    if (leadData) {
      try {
        const candidate = JSON.parse(leadData);
        const token = process.env.TELECRM_WEBSITE_API_TOKEN;

        if (!token) {
          throw new Error("TeleCRM website API token is missing");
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
                name: candidate.name,
                phone: candidate.phone,
                email: candidate.email
              }
            })
          }
        );

        const crmResult = await crmResponse.json();

        if (!crmResponse.ok ||
            !["Created", "Updated"].includes(crmResult.status)) {
          throw new Error(
            `TeleCRM lead submission failed: ${crmResult.errorMessage || crmResponse.status}`
          );
        }

        // Delete temporary candidate data only after CRM success
        await redis.del(`otp-lead:${email}`);

        console.log("TeleCRM website lead submitted:", crmResult.status);

      } catch (crmError) {
        // Do not block OTP verification or brochure download
        console.error("TELECRM INTEGRATION ERROR:", crmError.message);
      }
    }

    return res.status(200).json({ success: true });

  } catch (err) {
    console.error("OTP VERIFY ERROR:", err);

    return res.status(500).json({
      success: false,
      message: "Unable to verify OTP. Please try again."
    });
  }
}
