/* THADABBUR TRACKER backend sync (Supabase REST + email OTP).
   Dormant until window.THADABBUR_BACKEND has supabaseUrl + supabaseAnonKey.
   When dormant the app behaves exactly as the local demo. */
(function(){
"use strict";
var CFG=window.THADABBUR_BACKEND||{};
var enabled=!!(CFG.supabaseUrl&&CFG.supabaseAnonKey);
window.ThadabburBackend={enabled:enabled,queueSync:function(){},pull:function(){return Promise.resolve(false);}};
if(!enabled)return;

var SKEY="thadabbur_session_v1";
var session=null;try{session=JSON.parse(localStorage.getItem(SKEY)||"null");}catch(e){}
var isAdmin=false, syncTimer=null, pulling=false, pendingProfile=null, pendingAdminEmail="";

function saveSession(s){session=s;try{s?localStorage.setItem(SKEY,JSON.stringify(s)):localStorage.removeItem(SKEY);}catch(e){}}
function headers(auth){var h={"apikey":CFG.supabaseAnonKey,"Content-Type":"application/json"};
  h.Authorization="Bearer "+(auth&&session?session.access_token:CFG.supabaseAnonKey);return h;}
function api(path,opts){opts=opts||{};opts.headers=Object.assign(headers(true),opts.headers||{});
  return fetch(CFG.supabaseUrl+path,opts).then(function(r){
    return r.text().then(function(tx){var j=null;try{j=tx?JSON.parse(tx):null;}catch(e){}
      if(!r.ok)throw new Error((j&&(j.message||j.msg||j.error_description))||("HTTP "+r.status));
      return j;});});}
function refreshIfNeeded(){
  if(!session)return Promise.resolve(false);
  if(session.expires_at&&session.expires_at>Date.now()/1000+60)return Promise.resolve(true);
  if(!session.refresh_token)return Promise.resolve(false);
  return fetch(CFG.supabaseUrl+"/auth/v1/token?grant_type=refresh_token",{method:"POST",
    headers:headers(false),body:JSON.stringify({refresh_token:session.refresh_token})})
    .then(function(r){return r.json();}).then(function(j){
      if(!j.access_token)throw new Error("refresh failed");
      saveSession({access_token:j.access_token,refresh_token:j.refresh_token,
        expires_at:j.expires_at,email:(j.user&&j.user.email)||session.email,
        user_id:j.user&&j.user.id});return true;})
    .catch(function(){saveSession(null);return false;});
}
function sendOtp(email){
  return fetch(CFG.supabaseUrl+"/auth/v1/otp",{method:"POST",headers:headers(false),
    body:JSON.stringify({email:email,create_user:true,
      options:{email_redirect_to:location.origin+location.pathname}})})
    .then(function(r){
      if(!r.ok)return r.text().then(function(t){
        var j=null;try{j=JSON.parse(t);}catch(e){}
        var msg=(j&&(j.msg||j.message))||t||"OTP send failed";
        if(r.status===429||/rate limit/i.test(msg))
          msg="OTP email limit — கொஞ்சம் wait பண்ணி மறுபடி try பண்ணுங்க";
        throw new Error(msg);});});
}
function otpErrorToast(e){
  toast(e&&e.message&&/limit/i.test(e.message)?e.message
    :"OTP அனுப்ப முடியல — email check பண்ணுங்க");
}
function verifyOtp(email,code){
  return fetch(CFG.supabaseUrl+"/auth/v1/verify",{method:"POST",headers:headers(false),
    body:JSON.stringify({email:email,token:code,type:"email"})})
    .then(function(r){return r.json().then(function(j){
      if(!r.ok||!j.access_token)throw new Error(j.msg||j.message||"OTP wrong");
      saveSession({access_token:j.access_token,refresh_token:j.refresh_token,
        expires_at:j.expires_at,email:j.user.email,user_id:j.user.id});});});
}
function checkAdmin(){
  if(!session)return Promise.resolve(false);
  return api("/rest/v1/thadabbur_admins?select=email&email=eq."+encodeURIComponent(session.email))
    .then(function(rows){isAdmin=!!(rows&&rows.length);return isAdmin;})
    .catch(function(){isAdmin=false;return false;});
}

/* ---------- Pull cloud -> local store ---------- */
function pull(){
  if(pulling||!session)return Promise.resolve(false);pulling=true;
  return refreshIfNeeded().then(function(ok){
    if(!ok)throw new Error("no session");
    return checkAdmin();
  }).then(function(){
    return Promise.all([
      api("/rest/v1/thadabbur_settings?id=eq.1&select=data"),
      api("/rest/v1/thadabbur_announcements?select=*&order=sort_order.asc,created_at.asc"),
      api("/rest/v1/thadabbur_students?select=*"),
      api("/rest/v1/thadabbur_daily_logs?select=*"),
      api("/rest/v1/thadabbur_fees?select=*")
    ]);
  }).then(function(res){
    var settings=res[0]&&res[0][0]&&res[0][0].data;
    if(settings){
      if(settings.features)store.features=settings.features;
      if(settings.featureMeta)store.featureMeta=settings.featureMeta;
      if(settings.deletedFeatures)store.deletedFeatures=settings.deletedFeatures;
      if(settings.items&&settings.items.length)store.items=settings.items;
      if(settings.adminEmail)store.adminEmail=settings.adminEmail;
    }
    store.announcements=(res[1]||[]).map(function(a){
      return{title:a.title,body:a.body,when:a.when_label||"Admin",_id:a.id};});
    store.annInit=true;
    var byId={},cloudStudents={},cloudMeta={},cloudFees={};
    (res[2]||[]).forEach(function(s){byId[s.id]=s;cloudMeta[s.name]={mobile:s.mobile||"",email:s.email,qc:s.qc_number||"",_id:s.id};
      cloudStudents[s.name]={days:{}};});
    (res[3]||[]).forEach(function(l){var s=byId[l.student_id];if(!s)return;
      cloudStudents[s.name].days[l.log_date]={thad:l.thad||[],prayer:l.prayer||[]};});
    (res[4]||[]).forEach(function(f){var s=byId[f.student_id];if(!s)return;
      cloudFees[s.name]={paid:!!f.paid,amount:Number(f.amount)||500,month:f.month};});
    if(isAdmin){
      /* Admin sees exactly the cloud roster (deletes on other phones disappear here). */
      store.students=cloudStudents;store.studentsMeta=cloudMeta;store.fees=cloudFees;
      store.seeded=true;
    }else{
      /* Student: merge own cloud data, keep local ticks not yet pushed. */
      Object.keys(cloudStudents).forEach(function(name){
        if(!store.students[name])store.students[name]=cloudStudents[name];
        else Object.keys(cloudStudents[name].days).forEach(function(d){
          store.students[name].days[d]=cloudStudents[name].days[d];});
        store.studentsMeta[name]=cloudMeta[name];
        if(cloudFees[name])store.fees[name]=cloudFees[name];
      });
    }
    try{localStorage.setItem(KEY,JSON.stringify(store));}catch(e){}
    if(typeof renderStudent==="function")renderStudent();
    if(typeof renderAdmin==="function"&&typeof adminAuthed!=="undefined"&&adminAuthed)renderAdmin();
    if(typeof applyFeatures==="function")applyFeatures();
    pulling=false;return true;
  }).catch(function(){pulling=false;return false;});
}

/* ---------- Push local -> cloud ---------- */
function upsert(table,rows,onConflict){
  if(!rows.length)return Promise.resolve();
  return api("/rest/v1/"+table+(onConflict?"?on_conflict="+onConflict:""),{method:"POST",
    headers:{"Prefer":"resolution=merge-duplicates,return=representation"},
    body:JSON.stringify(rows)});
}
function pushStudent(){
  var prof=store.profile;if(!prof||!session)return Promise.resolve();
  var row={name:prof.name,mobile:prof.mobile,email:prof.email.toLowerCase(),qc_number:prof.qc||"",user_id:session.user_id};
  return upsert("thadabbur_students",[row],"email").then(function(rows){
    var sid=rows&&rows[0]&&rows[0].id;if(!sid)return;
    var days=(store.students[prof.name]||{}).days||{};
    var logs=Object.keys(days).map(function(d){return{student_id:sid,log_date:d,
      thad:days[d].thad||[],prayer:days[d].prayer||[]};});
    return upsert("thadabbur_daily_logs",logs,"student_id,log_date");
  });
}
function pushAdmin(){
  var settings={features:store.features,featureMeta:store.featureMeta,
    deletedFeatures:store.deletedFeatures,items:store.items,adminEmail:store.adminEmail};
  var jobs=[upsert("thadabbur_settings",[{id:1,data:settings}],"id")];
  /* announcements: replace whole list */
  jobs.push(api("/rest/v1/thadabbur_announcements?id=not.is.null",{method:"DELETE"})
    .then(function(){
      var rows=(store.announcements||[]).map(function(a,i){return{title:a.title,body:a.body||"",
        when_label:a.when||"Admin",sort_order:i};});
      return rows.length?api("/rest/v1/thadabbur_announcements",{method:"POST",
        body:JSON.stringify(rows)}):null;}));
  /* students + fees (admin-created rows have no user_id until student claims by email) */
  var names=Object.keys(store.studentsMeta||{});
  var rows=names.map(function(n){var m=store.studentsMeta[n];
    return{name:n,mobile:m.mobile||"",email:String(m.email||"").toLowerCase(),qc_number:m.qc||""};})
    .filter(function(r){return r.email;});
  jobs.push(upsert("thadabbur_students",rows,"email").then(function(saved){
    var feeRows=[];
    (saved||[]).forEach(function(s){var f=store.fees[s.name];
      if(f)feeRows.push({student_id:s.id,amount:Number(f.amount)||500,paid:!!f.paid,
        month:f.month||monthPrefix()});});
    return upsert("thadabbur_fees",feeRows,"student_id");
  }));
  /* deleted students: remove by name (admin only, RLS enforced) */
  (store.deletedStudents||[]).forEach(function(n){
    jobs.push(api("/rest/v1/thadabbur_students?name=eq."+encodeURIComponent(n),{method:"DELETE"}));
  });
  return Promise.all(jobs);
}
function queueSync(){
  if(!session)return;
  clearTimeout(syncTimer);
  syncTimer=setTimeout(function(){
    refreshIfNeeded().then(function(ok){if(!ok)return;
      return checkAdmin().then(function(){return isAdmin?pushAdmin():pushStudent();});
    }).catch(function(){/* offline: local copy stays, next change retries */});
  },800);
}
window.ThadabburBackend={enabled:true,queueSync:queueSync,pull:pull,
  isAdmin:function(){return isAdmin;}};

/* ---------- OTP entry / admin gate interception ---------- */
function showOtpRow(kind){
  var row=document.getElementById(kind==="admin"?"adminOtpRow":"entryOtpRow");
  if(row)row.classList.remove("hidden");
  var inp=document.getElementById(kind==="admin"?"adminOtp":"entryOtp");
  if(inp)inp.focus();
}
document.addEventListener("click",function(e){
  var id=e.target&&e.target.id;
  if(id==="entrySave"){
    var name=document.getElementById("entryName").value.trim();
    var mobile=document.getElementById("entryMobile").value.trim();
    var email=document.getElementById("entryEmail").value.trim().toLowerCase();
    var qc=(document.getElementById("entryQc")||{}).value||"";qc=qc.trim();
    if(!name||mobile.replace(/\D/g,"").length<7||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)||!qc)return; /* let app toast */
    if(session&&session.email===email)return; /* already verified: normal flow, persist() syncs */
    e.stopPropagation();e.preventDefault();
    var code=(document.getElementById("entryOtp")||{}).value||"";
    if(pendingProfile&&pendingProfile.email===email&&code.trim()){
      verifyOtp(email,code.trim()).then(function(){
        pendingProfile=null;
        store.profile={name:name,mobile:mobile,email:email,qc:qc};store.currentName=name;
        ensureStudent(name);store.studentsMeta[name]={mobile:mobile,email:email,qc:qc};
        persist();return pull();
      }).then(function(){return checkAdmin();}).then(function(admin){
        if(admin){adminAuthed=true;showView(true);}else showView(false);
        toast("Save ஆச்சு ✓");
      }).catch(function(){toast("OTP wrong — மறுபடி check பண்ணுங்க");});
    }else{
      pendingProfile={name:name,mobile:mobile,email:email,qc:qc};
      sendOtp(email).then(function(){showOtpRow("entry");
        toast("Email-க்கு OTP வந்திருக்கும் — code போட்டு Save பண்ணுங்க");})
        .catch(otpErrorToast);
    }
  }
  if(id==="adminGateBtn"){
    var aemail=document.getElementById("adminEmailInput").value.trim().toLowerCase();
    if(session&&session.email===aemail){
      e.stopPropagation();e.preventDefault();
      checkAdmin().then(function(admin){
        if(admin){adminAuthed=true;pull().then(function(){showView(true);});
          toast("Admin open ஆச்சு ✓");}
        else toast("இது admin email இல்ல");});
      return;
    }
    e.stopPropagation();e.preventDefault();
    var acode=(document.getElementById("adminOtp")||{}).value||"";
    if(pendingAdminEmail===aemail&&acode.trim()){
      verifyOtp(aemail,acode.trim()).then(function(){return checkAdmin();})
        .then(function(admin){
          if(!admin){toast("இது admin email இல்ல");return;}
          pendingAdminEmail="";adminAuthed=true;
          pull().then(function(){showView(true);});toast("Admin open ஆச்சு ✓");})
        .catch(function(){toast("OTP wrong — மறுபடி check பண்ணுங்க");});
    }else{
      pendingAdminEmail=aemail;
      sendOtp(aemail).then(function(){showOtpRow("admin");
        toast("Email-க்கு OTP வந்திருக்கும் — code போட்டு Open பண்ணுங்க");})
        .catch(otpErrorToast);
    }
  }
},true);

/* On load: restore session, pull cloud, poll every 20s so admin changes
   (feature OFF/delete/announcement) reflect on student phones. */
refreshIfNeeded().then(function(ok){if(ok)return pull();});
setInterval(function(){if(session&&!document.hidden)pull();},20000);
})();
