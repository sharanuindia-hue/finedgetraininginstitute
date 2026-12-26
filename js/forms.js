/* FINEDGE UTM TRACKING */

const admissionUtm = (() => {

  const params = new URLSearchParams(window.location.search);

  const keys = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term"
  ];

  const tracking = {};

  keys.forEach(key => {
    if (params.get(key)) {
      tracking[key] = params.get(key).slice(0, 150);
    }
  });

  try {

    if (Object.keys(tracking).length > 0) {

      sessionStorage.setItem(
        "finedge_utm",
        JSON.stringify(tracking)
      );

      return tracking;
    }

    return JSON.parse(
      sessionStorage.getItem("finedge_utm") || "{}"
    );

  } catch {
    return tracking;
  }

})();


async function postData(url, data) {

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(data)
  });

  return res.json();

}


document.addEventListener("DOMContentLoaded", () => {

  /* CONTACT FORMS */

  [
    "contact-form-main",
    "contact-form-home",
    "contact-form-pop"
  ].forEach(id => {

    const form = document.getElementById(id);

    if (!form) return;

    form.addEventListener("submit", async e => {

      e.preventDefault();

      const data = Object.fromEntries(new FormData(form));

      try {

        const res = await postData(
          "/api/contact-form",
          data
        );

        if (res.success) {

          window.location.href = "/Thank-you.html";

        } else {

          alert("Submission failed. Please try again.");

        }

      } catch {

        alert("Network error. Please try later.");

      }

    });

  });


  /* ADMISSION FORM */

  const applyForm = document.getElementById("applyForm");

  const sendApplyOtpBtn =
    document.getElementById("sendApplyOtpBtn");

  const verifyApplyOtpBtn =
    document.getElementById("verifyApplyOtpBtn");

  const applyOtpSection =
    document.getElementById("applyOtpSection");

  const applyOtpInput =
    document.getElementById("applyOtpInput");

  const submitApplyBtn =
    document.getElementById("submitApplyBtn");

  const resendOtpBtn =
    document.getElementById("resendOtpBtn");

  const otpTimer =
    document.getElementById("otpTimer");

  let verified = false;
  let verifiedEmail = "";
  let admissionSubmitting = false;
  let timerInterval;


  /* AUTO OPEN ADMISSION FORM */

  const params = new URLSearchParams(window.location.search);

  if (
    params.get("apply") === "1" &&
    document.getElementById("applyModal")
  ) {

    $("#applyModal").modal("show");

  }


  /* ADMISSION OTP TIMER */

  function startOtpTimer() {

    if (!otpTimer || !resendOtpBtn) return;

    clearInterval(timerInterval);

    let time = 60;

    resendOtpBtn.classList.add("d-none");
    otpTimer.classList.remove("d-none");

    timerInterval = setInterval(() => {

      otpTimer.innerText = `Resend OTP in ${time}s`;

      time--;

      if (time < 0) {

        clearInterval(timerInterval);

        otpTimer.classList.add("d-none");
        resendOtpBtn.classList.remove("d-none");

      }

    }, 1000);

  }


  /* SEND ADMISSION OTP */

  async function sendAdmissionOtp(e) {

    e.preventDefault();

    if (!applyForm || !sendApplyOtpBtn) return;

    const formData = new FormData(applyForm);

    const name = formData.get("name")?.trim();
    const email = formData.get("email")?.trim();
    const phone = formData.get("phone")?.trim();

    if (!name || !email || !phone) {

      alert("Please enter name, email and phone");
      return;

    }

    verified = false;
    verifiedEmail = "";

    if (submitApplyBtn) {
      submitApplyBtn.disabled = true;
    }

    sendApplyOtpBtn.disabled = true;
    sendApplyOtpBtn.innerText = "Sending...";

    if (resendOtpBtn) {
      resendOtpBtn.disabled = true;
    }

    try {

      const res = await postData("/api/otp-send", {
        name,
        email,
        phone
      });

      if (res.success) {

        alert("OTP sent to your email");

        applyOtpSection?.classList.remove("d-none");

        if (verifyApplyOtpBtn) {
          verifyApplyOtpBtn.disabled = false;
        }

        startOtpTimer();

      } else {

        alert(res.message || "Failed to send OTP");

      }

    } catch {

      alert("Unable to send OTP. Please try again.");

    } finally {

      sendApplyOtpBtn.disabled = false;
      sendApplyOtpBtn.innerText = "Send OTP";

      if (resendOtpBtn) {
        resendOtpBtn.disabled = false;
      }

    }

  }

  sendApplyOtpBtn?.addEventListener(
    "click",
    sendAdmissionOtp
  );

  resendOtpBtn?.addEventListener(
    "click",
    sendAdmissionOtp
  );


  /* VERIFY ADMISSION OTP */

  verifyApplyOtpBtn?.addEventListener("click", async e => {

    e.preventDefault();

    const email = applyForm
      ?.querySelector('input[name="email"]')
      ?.value.trim();

    const otp = applyOtpInput?.value.trim();

    if (!email || !otp) {

      alert("Please enter email and OTP");
      return;

    }

    verifyApplyOtpBtn.disabled = true;

    try {

      const res = await postData("/api/otp-verify", {
        email,
        otp
      });

      if (res.success) {

        verified = true;
        verifiedEmail = email.toLowerCase();

        if (submitApplyBtn) {
          submitApplyBtn.disabled = false;
        }

        if (sendApplyOtpBtn) {
          sendApplyOtpBtn.disabled = true;
        }

        verifyApplyOtpBtn.disabled = true;

        clearInterval(timerInterval);

        alert("OTP verified successfully");

        applyOtpSection?.classList.add("d-none");

      } else {

        alert(res.message || "Invalid OTP");

        verifyApplyOtpBtn.disabled = false;

      }

    } catch {

      alert("OTP verification failed. Please try again.");

      verifyApplyOtpBtn.disabled = false;

    }

  });


  /* RESET VERIFICATION IF EMAIL CHANGES */

  applyForm
    ?.querySelector('input[name="email"]')
    ?.addEventListener("input", () => {

      verified = false;
      verifiedEmail = "";

      if (submitApplyBtn) {
        submitApplyBtn.disabled = true;
      }

      if (sendApplyOtpBtn) {
        sendApplyOtpBtn.disabled = false;
      }

      if (verifyApplyOtpBtn) {
        verifyApplyOtpBtn.disabled = false;
      }

    });


  /* SUBMIT ADMISSION APPLICATION */

  applyForm?.addEventListener("submit", async e => {

    e.preventDefault();

    const data = Object.fromEntries(new FormData(applyForm));

    if (
      !verified ||
      String(data.email || "").trim().toLowerCase() !== verifiedEmail
    ) {

      alert("Please verify OTP before submitting the form");
      return;

    }

    if (admissionSubmitting) return;

    admissionSubmitting = true;

    if (submitApplyBtn) {

      submitApplyBtn.disabled = true;
      submitApplyBtn.innerText = "Submitting...";

    }

    Object.assign(data, admissionUtm);

    let redirecting = false;

    try {

      const result = await postData(
        "/api/apply-form",
        data
      );

      if (!result.success) {

        alert("Submission failed. Please try again.");
        return;

      }

      if (!result.reference || !result.paymentToken) {

        alert("Application received. Please contact Finedge for payment.");
        return;

      }

      /* SAVE ADMISSION PAYMENT SESSION */

      try {

        sessionStorage.setItem(
          "finedge_admission",
          JSON.stringify({
            reference: result.reference,
            paymentToken: result.paymentToken
          })
        );

        sessionStorage.removeItem(
          "finedge_admission_pending"
        );

        sessionStorage.removeItem(
          "finedge_admission_confirmed"
        );

      } catch {

        alert("Application received. Please contact Finedge for payment.");
        return;

      }

      /* REDIRECT TO PAYMENT PAGE */

      redirecting = true;

      window.location.href = "/admission-payment.html";

    } catch {

      alert("Server error. Please contact Finedge before resubmitting.");

    } finally {

      if (!redirecting) {

        admissionSubmitting = false;

        if (submitApplyBtn) {

          submitApplyBtn.disabled = !verified;
          submitApplyBtn.innerText = "Submit Admission Form";

        }

      }

    }

  });


  /* BROCHURE DOWNLOAD OTP */

  const otpName = document.getElementById("otpName");
  const otpEmail = document.getElementById("otpEmail");
  const otpPhone = document.getElementById("otpPhone");
  const otpInput = document.getElementById("otpInput");

  const sendOtpBtn =
    document.getElementById("sendOtpBtn");

  const verifyOtpBtn =
    document.getElementById("verifyOtpBtn");


  /* SEND BROCHURE OTP */

  sendOtpBtn?.addEventListener("click", async e => {

    e.preventDefault();

    const name = otpName?.value.trim();
    const email = otpEmail?.value.trim();
    const phone = otpPhone?.value.trim();

    if (!name || !email || !phone) {

      alert("Please fill all details");
      return;

    }

    sendOtpBtn.disabled = true;
    sendOtpBtn.innerText = "Sending...";

    try {

      const data = await postData("/api/otp-send", {
        name,
        email,
        phone
      });

      if (data.success) {

        alert("OTP sent to your email");

        document
          .getElementById("otpVerifySection")
          ?.classList.remove("d-none");

      } else {

        alert(data.message || "Failed to send OTP");

      }

    } catch {

      alert("Server error");

    } finally {

      sendOtpBtn.disabled = false;
      sendOtpBtn.innerText = "Send OTP";

    }

  });


  /* VERIFY BROCHURE OTP */

  verifyOtpBtn?.addEventListener("click", async e => {

    e.preventDefault();

    const email = otpEmail?.value.trim();
    const otp = otpInput?.value.trim();

    if (!email || !otp) {

      alert("Enter email and OTP");
      return;

    }

    try {

      const data = await postData("/api/otp-verify", {
        email,
        otp
      });

      if (data.success) {

        window.location.href =
          "https://www.finedgetraininginstitute.com/boucher/Finedge-Brochure.pdf";

      } else {

        alert(data.message || "Invalid OTP");

      }

    } catch {

      alert("Server error");

    }

  });

});
