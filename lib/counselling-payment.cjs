const crypto = require("crypto");
const nodemailer = require("nodemailer");
const bookConfirmed = require("./counselling-booking.cjs");
const FEE = 9900;
const HOLD_MS = 10*60*1000;
const SUPPORT = "Contact Finedge at info@finedgetraininginstitute.com or +91 84313 05295.";
const reply = (body,status=200) => Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
const hash = v => crypto.createHash("sha256").update(v).digest("hex");
function sameHex(a,b) {
  return typeof a==="string" && typeof b==="string" && /^[0-9a-f]{64}$/i.test(a) && /^[0-9a-f]{64}$/i.test(b) && crypto.timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));
}
function err(status,message){return Object.assign(new Error(message),{status});}
function config(){
  const {SUPABASE_URL,SUPABASE_SECRET_KEY,RAZORPAY_KEY_ID,RAZORPAY_KEY_SECRET,COUNSELLING_WEBHOOK_SECRET,GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET}=process.env;
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY || !RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET || !COUNSELLING_WEBHOOK_SECRET || !GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw err(503,"Counselling payment service is not configured.");
  return {SUPABASE_URL,SUPABASE_SECRET_KEY,RAZORPAY_KEY_ID,RAZORPAY_KEY_SECRET,COUNSELLING_WEBHOOK_SECRET,GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET};
}
async function db(c,table,query={},method="GET",body){
  const url=new URL(c.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/"+table);
  for(const [k,v] of Object.entries(query))url.searchParams.set(k,v);
  const r=await fetch(url,{method,headers:{apikey:c.SUPABASE_SECRET_KEY,Authorization:"Bearer "+c.SUPABASE_SECRET_KEY,"Content-Type":"application/json",Prefer:"return=representation"},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok)throw err(r.status===409?409:503,r.status===409?"This slot is no longer available. Choose another slot.":"Reservation service temporarily unavailable.");
  return r.json();
}
const table="counselling_payments";
const byId=id=>({id:"eq."+id});
const select=async(c,id)=>(await db(c,table,byId(id)))[0];
const patch=async(c,id,filter,body)=>(await db(c,table,{...byId(id),...filter},"PATCH",body))[0];
async function razor(c,path,method="GET",body){
  const r=await fetch("https://api.razorpay.com/v1"+path,{method,headers:{Authorization:"Basic "+Buffer.from(c.RAZORPAY_KEY_ID+":"+c.RAZORPAY_KEY_SECRET).toString("base64"),"Content-Type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
  if(!r.ok)throw err(503,"Payment service temporarily unavailable. Do not pay again if already charged.");
  return r.json();
}
function validatedCandidate(input){
  const limits={full_name:120,mobile:20,email:254,qualification:150,programme:150,career_goal:2000};
  const o={};
  for(const [k,max] of Object.entries(limits)){
    if(typeof input[k]!=="string"||!input[k].trim()||input[k].trim().length>max)throw err(400,"Please enter valid "+k.replace(/_/g," ")+".");
    o[k]=input[k].trim();
  }
  o.email=o.email.toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.email)||!/^[+0-9\s()-]{8,20}$/.test(o.mobile))throw err(400,"Please enter a valid email and mobile.");
  if(typeof input.appointment_start!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?(?:Z|[+-]\d{2}:\d{2})$/.test(input.appointment_start))throw err(400,"Select a valid appointment time.");
  const start=new Date(input.appointment_start);
  if(!Number.isFinite(start.getTime())||start.getTime()<=Date.now()+HOLD_MS||start.getTime()>Date.now()+90*86400000)throw err(400,"Choose a slot at least 10 minutes away and within 90 days.");
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",weekday:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(start).map(p=>[p.type,p.value]));
  const min=Number(parts.hour)*60+Number(parts.minute);
  if(parts.weekday==="Sun"||parts.second!=="00"||min%20!==0||min<600||min+20>1140)throw err(400,"Select a valid 20-minute Finedge counselling slot.");
  o.appointment_start=start.toISOString();
o.whatsapp_reminders_opt_in=input.whatsapp_reminders_opt_in===true;
return o;
}
async function ensureCalendarFree(c,start){
  const credentials=await db(c,"google_calendar_credentials",{id:"eq.1",select:"refresh_token"});
  if(!credentials[0]?.refresh_token)throw err(503,"Calendar is not connected.");
  const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:c.GOOGLE_CLIENT_ID,client_secret:c.GOOGLE_CLIENT_SECRET,refresh_token:credentials[0].refresh_token,grant_type:"refresh_token"})});
  const t=await r.json();
  if(!r.ok||!t.access_token)throw err(503,"Calendar is temporarily unavailable.");
  const b=await fetch("https://www.googleapis.com/calendar/v3/freeBusy",{method:"POST",headers:{Authorization:"Bearer "+t.access_token,"Content-Type":"application/json"},body:JSON.stringify({timeMin:start,timeMax:new Date(Date.parse(start)+20*60000).toISOString(),timeZone:"Asia/Kolkata",items:[{id:"primary"}]})});
  const result=await b.json(), cal=result.calendars?.primary;
  if(!b.ok||!cal||cal.errors?.length)throw err(503,"Calendar is temporarily unavailable.");
  if(cal.busy?.length)throw err(409,"This slot is no longer available. Choose another slot.");
}
function checkoutResponse(c,row){
  return {success:true,state:row.state,reference:row.id,order_id:row.order_id,key_id:c.RAZORPAY_KEY_ID,amount:FEE,currency:"INR",hold_until:row.hold_until};
}
async function create(c,input){
  // Browser generates and retains the reference/token before requesting a checkout.
  // Repeating the same request cannot create a second payable order.
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.reference||"")||!/^([a-f0-9]{64})$/i.test(input.token||""))throw err(400,"Invalid checkout reference.");
  const id=input.reference, token_hash=hash(input.token);
  const existing=await select(c,id);
  if(existing){
    if(!sameHex(existing.token_hash,token_hash))throw err(404,"Checkout not found.");
    if(existing.state==="awaiting"&&Date.parse(existing.hold_until)>Date.now()&&existing.order_id)return reply(checkoutResponse(c,existing));
    return reply(statusResult(existing));
  }
  const candidate=validatedCandidate(input.candidate||{});
  const start=candidate.appointment_start;
  // Do not release a processing/confirmed payment. A late capture on an expired
  // order is recorded for staff review rather than used to double-book a slot.
  await db(c,table,{appointment_start:"eq."+start,state:"in.(creating,awaiting)",hold_until:"lte."+new Date().toISOString()},"PATCH",{state:"expired"});
  const booked=await db(c,"counselling_bookings",{appointment_start:"eq."+start,booking_status:"in.(pending,confirmed)",select:"id"});
  if(booked.length)throw err(409,"This slot is no longer available. Choose another slot.");
  await ensureCalendarFree(c,start);
  const hold_until=new Date(Date.now()+HOLD_MS).toISOString();
  await db(c,table,{},"POST",{id,token_hash,candidate,appointment_start:start,hold_until,state:"creating"});
  let order;
  try{
    order=await razor(c,"/orders","POST",{amount:FEE,currency:"INR",receipt:"c_"+id,notes:{purpose:"finedge_counselling",reference:id}});
    if(!/^order_[A-Za-z0-9]+$/.test(order.id||"")||order.amount!==FEE||order.currency!=="INR")throw err(503,"Invalid payment order.");
    const row=await patch(c,id,{state:"eq.creating"},{state:"awaiting",order_id:order.id});
    if(!row)throw err(503,"This reservation has expired.");
    return reply(checkoutResponse(c,row));
  }catch(e){
    // Do not offer a payable order unless it has been stored in the database.
    if(!order?.id)await patch(c,id,{state:"eq.creating"},{state:"failed"}).catch(()=>{});
    throw e;
  }
}
function statusResult(row){
  const base={success:true,state:row.state,reference:row.id};
  if(row.state==="confirmed")return {...base,...row.result,state:"confirmed"};
  if(row.state==="needs_review")return {...base,payment_id:row.payment_id,message:"Payment received, but your appointment could not be confirmed. Do not pay again. "+SUPPORT};
  if(row.state==="processing")return {...base,payment_id:row.payment_id,message:"Payment received. Appointment confirmation is processing. Do not pay again."};
  if(row.state==="creating"&&Date.parse(row.hold_until)>Date.now())return {...base,message:"Preparing your payment order. Check status again shortly."};
  if(row.state==="failed")return {...base,message:"Payment order could not be created. You may start a fresh booking."};
  if(row.state==="expired"||Date.parse(row.hold_until)<=Date.now())return {...base,state:"expired",message:"The slot hold has expired. If you completed payment, do not pay again; check status or contact Finedge."};
  return {...base,state:"awaiting",message:"Payment not yet confirmed. You can complete the existing checkout or check status."};
}
async function alertStaff(row,reason){
  try{
    if(!process.env.EMAIL_USER||!process.env.EMAIL_PASS)return;
    const transporter=nodemailer.createTransport({host:"smtpout.secureserver.net",port:465,secure:true,auth:{user:process.env.EMAIL_USER,pass:process.env.EMAIL_PASS},connectionTimeout:8000,greetingTimeout:8000,socketTimeout:8000});
    await transporter.sendMail({from:process.env.EMAIL_USER,to:["info@finedgetraininginstitute.com","coordinator@finedgetraininginstitute.com"],subject:"ACTION REQUIRED: Paid counselling booking",text:`INR 99.00 paid. Checkout: ${row.id}\nRazorpay payment: ${row.payment_id}\nCandidate: ${row.candidate.full_name}\nEmail: ${row.candidate.email}\nSlot: ${row.appointment_start}\nReason: ${reason}\nPlease reconcile in Razorpay and Supabase. Arrange an alternate slot or refund as appropriate; do not ask the candidate to pay again.`});
  }catch(e){console.error("Counselling reconciliation notification failed");}
}
async function review(c,row,paymentId,reason,filters){
  const updated=await patch(c,row.id,filters,{state:"needs_review",payment_id:paymentId,review_reason:reason});
  if(updated){await alertStaff(updated,reason);return updated;}
  return await select(c,row.id);
}
function resultFromBooking(b){
  return {success:true,booking_id:b.id,appointment_start:b.appointment_start,appointment_end:b.appointment_end,time_zone:"Asia/Kolkata",google_meet_link:b.google_meet_link};
}
async function reconcileProcessing(c,row){
  // If a previous request finished booking but timed out during notifications,
  // recover the existing confirmed booking instead of creating a duplicate.
  const [b]=await db(c,"counselling_bookings",{counselling_payment_ref:"eq."+row.id,booking_status:"eq.confirmed",select:"id,appointment_start,appointment_end,google_meet_link"});
  if(b?.google_meet_link)return await patch(c,row.id,{state:"eq.processing"},{state:"confirmed",result:resultFromBooking(b)})||await select(c,row.id);
  if(row.processing_started_at && Date.parse(row.processing_started_at)<Date.now()-10*60000)
    return review(c,row,row.payment_id,"Booking process interrupted; reconcile before rebooking",{state:"eq.processing"});
  return row;
}
async function finalize(c,row,paymentId){
  if(!/^pay_[A-Za-z0-9]+$/.test(paymentId||""))throw err(400,"Invalid payment reference.");
  if(!row.order_id)throw err(409,"Payment order not ready.");
  const [payment,order]=await Promise.all([razor(c,"/payments/"+paymentId),razor(c,"/orders/"+row.order_id)]);
  if(payment.order_id!==row.order_id||order.id!==row.order_id||order.receipt!=="c_"+row.id||order.notes?.purpose!=="finedge_counselling"||payment.amount!==FEE||order.amount!==FEE||payment.currency!=="INR"||order.currency!=="INR")throw err(400,"Payment does not match this counselling order.");
  if(payment.status!=="captured"||order.status!=="paid"||Number(payment.amount_refunded||0)>0) return row;
  if(row.state==="confirmed"||row.state==="needs_review")return row;
  if(row.state==="processing")return reconcileProcessing(c,row);
  // Only one request (browser, webhook or polling) may claim the payment.
  // Expired holds never proceed to booking, even if payment is subsequently captured.
  const claimed=await patch(c,row.id,{state:"eq.awaiting",hold_until:"gt."+new Date().toISOString()},{state:"processing",payment_id:paymentId,processing_started_at:new Date().toISOString()});
  if(!claimed){
    const latest=await select(c,row.id);
    if(latest.state==="expired"||(latest.state==="awaiting"&&Date.parse(latest.hold_until)<=Date.now()))
      return review(c,latest,paymentId,"Payment captured after slot hold expired",{state:"in.(expired,awaiting)"});
    if(latest.state==="processing")return reconcileProcessing(c,latest);
    return latest;
  }
  let code=500, result;
  const adapter={setHeader(){},status(s){code=s;return this;},json(body){result=body;return body;}};
  try{
    await bookConfirmed({method:"POST",body:claimed.candidate},adapter,claimed);
    if(code===201&&result?.success&&result.google_meet_link){
      return await patch(c,claimed.id,{state:"eq.processing"},{state:"confirmed",result})||await select(c,claimed.id);
    }
    const recovered=await reconcileProcessing(c,claimed);
    if(recovered.state==="confirmed")return recovered;
    return review(c,claimed,paymentId,"Booking failed after payment: "+String(result?.error||"Unknown booking error").slice(0,200),{state:"eq.processing"});
  }catch(e){
    const recovered=await reconcileProcessing(c,claimed);
    if(recovered.state==="confirmed")return recovered;
    return review(c,claimed,paymentId,"Booking confirmation unavailable",{state:"eq.processing"});
  }
}
async function check(c,row){
  if(row.state==="confirmed"||row.state==="needs_review")return statusResult(row);
  if(row.state==="processing")return statusResult(await reconcileProcessing(c,row));
  if(row.order_id){
    const payments=await razor(c,"/orders/"+row.order_id+"/payments");
    const captured=payments.items?.find(p=>p.status==="captured"&&Number(p.amount_refunded||0)===0);
    if(captured)return statusResult(await finalize(c,row,captured.id));
  }
  return statusResult(row);
}
async function webhook(c,raw,signature){
  const expected=crypto.createHmac("sha256",c.COUNSELLING_WEBHOOK_SECRET).update(raw).digest("hex");
  if(!sameHex(signature,expected))throw err(400,"Invalid webhook signature.");
  const event=JSON.parse(raw.toString("utf8"));
  if(event.event!=="payment.captured")return reply({success:true});
  const entity=event.payload?.payment?.entity;
  if(!/^order_[A-Za-z0-9]+$/.test(entity?.order_id||"")||!/^pay_[A-Za-z0-9]+$/.test(entity?.id||""))return reply({success:true});
  const [row]=await db(c,table,{order_id:"eq."+entity.order_id});
  if(!row)return reply({success:true}); // Ignore admission or other Razorpay orders.
  const finalized=await finalize(c,row,entity.id);
  if(["awaiting","processing","expired","creating"].includes(finalized.state))throw err(503,"Counselling payment confirmation is still pending.");
  return reply({success:true});
}
async function handle(request){
  if(request.method!=="POST")return reply({success:false,error:"Method not allowed"},405);
  try{
    const c=config();
    const raw=Buffer.from(await request.arrayBuffer());
    if(raw.length>100000)throw err(413,"Request too large.");
    const signature=request.headers.get("x-razorpay-signature");
    if(signature)return await webhook(c,raw,signature);
    let input;try{input=JSON.parse(raw.toString("utf8"));}catch{throw err(400,"Invalid request.");}
    if(input.action==="create"){
      if(process.env.COUNSELLING_PAYMENTS_ENABLED!=="true")throw err(503,"Counselling checkout is temporarily unavailable. Please try again later.");
      return await create(c,input);
    }
    if(!["status","confirm"].includes(input.action))throw err(400,"Payment is required before booking.");
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.reference||"")||! /^[a-f0-9]{64}$/i.test(input.token||""))throw err(400,"Invalid checkout reference.");
    const row=await select(c,input.reference);
    if(!row||!sameHex(row.token_hash,hash(input.token)))throw err(404,"Checkout not found.");
    if(input.action==="status")return reply(await check(c,row));
    if(input.razorpay_order_id!==row.order_id||!/^pay_[A-Za-z0-9]+$/.test(input.razorpay_payment_id||""))throw err(400,"Payment order mismatch.");
    const expected=crypto.createHmac("sha256",c.RAZORPAY_KEY_SECRET).update(row.order_id+"|"+input.razorpay_payment_id).digest("hex");
    if(!sameHex(input.razorpay_signature,expected))throw err(400,"Invalid payment signature.");
    return reply(statusResult(await finalize(c,row,input.razorpay_payment_id)));
  }catch(e){
    console.error("Counselling payment request:",e.status||500);
    return reply({success:false,error:e.status?e.message:"Counselling payment service unavailable. If you have paid, do not pay again. "+SUPPORT},e.status||500);
  }
}
module.exports={handle};
