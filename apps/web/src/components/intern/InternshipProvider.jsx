"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { InternClient, internAuth, onInternSessionElsewhere, refreshInternSession, forgetInternToken, internLogoutPending, internCommandFailure, submitApplication, switchInternApplication } from "@/lib/intern-client.mjs";
import { createSnapshotRefresh } from "@/lib/intern-snapshot-refresh.mjs";
import { prepareInternSession } from "@/lib/intern-session-startup.mjs";
import { createInternQueryCache } from "@/lib/intern-query-cache.mjs";
import { policyMatches } from "@/lib/intern/internship-policies.mjs";
import { internQueryScope } from "@/lib/intern-query-scope.mjs";
import { canReconcileInternWrite, canRefreshInternWriteInBackground, reconcileInternWrite } from "@/lib/intern-committed-write.mjs";
import { clearViewAs, readViewAs, VIEW_ONLY_MESSAGE, viewAsRequest, viewOnlyFailure } from "@/lib/intern/view-as.mjs";
import LoadingIndicator from "@olentra/ui/LoadingIndicator";
import styles from "./session.module.css";

const Context = createContext(null);
const PENDING_KEY = "olentra_intern_pending_service_v1";
// Older builds kept an account-claim token here after applying; it is no longer used.
const clearLegacyPending = () => { try { sessionStorage.removeItem(PENDING_KEY); } catch { /* storage unavailable */ } };
// Test mode (admins only): every staff request asks for test accounts instead of real data. Kept per tab.
const TEST_MODE_KEY = "olentra_test_mode_v1";
const readTestMode = () => { try { return sessionStorage.getItem(TEST_MODE_KEY) === "on"; } catch { return false; } };
const isAdminAccount = account => account?.role === "company" && account?.staffRole === "admin";
const tabStorage = () => { try { return sessionStorage; } catch { return null; } };
const isPortalPath = path => path === "/intern/portal" || Boolean(path?.startsWith("/intern/portal/"));
const safeRedirect = (path, role) => { const home = role === "company" ? "/intern/dashboard" : "/intern/portal"; return typeof path === "string" && (path === home || path.startsWith(home + "/") || path.startsWith(home + "?")) && !path.includes("\\") ? path : home; };
const navigation = [{ id:"dashboard",label:"Dashboard",icon:"home" },{ id:"applications",label:"Applications",icon:"clipboard" },{ id:"custom-email",label:"Custom email",icon:"mail" },{ id:"email-log",label:"Email log",icon:"mailLog" },{ id:"analytics",label:"Analytics",icon:"chart" },{ id:"offers",label:"Offers",icon:"offer" },{ id:"public-assignments",label:"Public assignments",icon:"publicAssignment" },{ id:"handbook",label:"Handbook",icon:"handbook" },{ id:"attendance",label:"Attendance",icon:"attendance" },{ id:"activity",label:"Live activity",icon:"activity" },{ id:"test-accounts",label:"Test Accounts",icon:"test" },{ id:"interns",label:"Interns",icon:"users" },{ id:"quidlo",label:"Quidlo",icon:"clock" },{ id:"slack",label:"Slack",icon:"slack" },{ id:"projects",label:"Projects",icon:"briefcase" },{ id:"teams",label:"Teams",icon:"team" },{ id:"project-library",label:"Project library",icon:"library" },{ id:"certificates",label:"Certificates",icon:"certificate" },{ id:"roles",label:"Internship roles",icon:"roles" },{ id:"settings",label:"Settings",icon:"settings" },{ id:"staff",label:"Staff & Roles",icon:"users" }];
const dateRanges = [{id:"all",label:"All time",chartPeriod:"1Y"}];
const chart = { periods: ["30D","7D","3M","1Y"].map(id => ({ id, label:id, growth:0, comparison:"", maxValue:1, points:[{label:""}] })) };
const emptyMy = { application:null, intern:null, offer:null, interview:null, onboarding:{status:"Not started",acknowledged:false}, projects:[],tasks:[],submissions:[],certificates:[],messages:[],notifications:[],resources:[] };
const blank = { organization:{name:"Olentra",legalName:"Olentra Technologies Pvt. Ltd.",website:"/"}, user:{name:"",firstName:"",initials:"",email:"",role:""}, navigation, dateRanges, chart, quickActions:[], insights:[], programs:[], settings:{programEnabled:false,compensationMode:"both",programName:"Olentra Internship Program",defaultBatch:"",maxStipend:0,rejectionEmails:false,integrations:{},applicationDeadline:null}, applications:[],interns:[],projects:[],tasks:[],submissions:[],offers:[],onboarding:[],certificates:[],interviews:[],messages:[],notifications:[],resources:[],activity:[],metrics:[],analytics:{months:[],previousMonths:[],skills:[]} };
function mergeApplicationWorkflow(data, applicationId, workflow) {
  const next = { ...data };
  for (const [collection, key] of [["offers", "offer"], ["onboarding", "onboarding"], ["interns", "intern"]]) {
    next[collection] = [...(data[collection] || []).filter(row => row.applicationId !== applicationId), ...(workflow[key] ? [workflow[key]] : [])];
  }
  return next;
}
function shapeSnapshot(snapshot) {
  const raw = snapshot?.data || {}, account = snapshot?.account || null, applications = raw.applications || [];
  const stats = raw.analytics, statuses = stats?.statusCounts || {}, total = stats?.totalApplications || 0;
  // Current-status counts, matching the Analytics and Applications pages (not a cumulative funnel).
  const counts = { applications:total,shortlisted:statuses.Shortlisted || 0,selected:statuses.Selected || 0,joined:statuses.Joined || 0 };
  const definitions = [{id:"applications",label:"Total applications",tone:"blue",icon:"users"},{id:"shortlisted",label:"Currently shortlisted",tone:"purple",icon:"clipboard"},{id:"selected",label:"Currently selected",tone:"green",icon:"check"},{id:"joined",label:"Joined",tone:"orange",icon:"users"}];
  const user = account ? {...account, firstName:account.name?.split(" ")[0] || "", initials:(account.name || "").split(/\s+/).slice(0,2).map(p=>p[0]).join("").toUpperCase()} : blank.user;
  return { data:{...blank,...raw,user,settings:{...blank.settings,...raw.settings,integrations:{...blank.settings.integrations,...raw.settings?.integrations}}, programs:(raw.programs || []).map(p=>({...p,color:p.accent || "#2583ff", detail:p.fee == null || p.stipend == null ? "Not configured" : `Fee ₹${p.fee}, stipend ₹${p.stipend}`,share:total ? Math.round((stats?.byProgram?.[p.id] || 0) / total * 100) : 0})), metrics:raw.metrics?.length ? raw.metrics : definitions.map(m=>({...m,value:counts[m.id],change:null,trend:[]})),chart:stats ? { periods:[{id:"1Y",label:"12 months",maxValue:Math.max(1,...stats.months.map(m=>m.applications || 0)),points:stats.months}] } : chart,navigation,dateRanges,quickActions:raw.quickActions || [],insights:raw.insights || []}, my:{...emptyMy,...snapshot?.my}, account };
}
export function InternshipProvider({ children }) {
  const pathname = usePathname();
  const [snapshot,setSnapshot]=useState(()=>shapeSnapshot(null)), [ready,setReady]=useState(false), [authReady,setAuthReady]=useState(false), [sessionReady,setSessionReady]=useState(false), [authUnavailable,setAuthUnavailable]=useState(false), [connected,setConnected]=useState(false), [workspaceState,setWorkspaceState]=useState(null), [sessionNotice,setSessionNotice]=useState(""), [toast,setToast]=useState(""), [query,setQuery]=useState(""), [dateRange,setDateRange]=useState("all"), [notificationDialog,setNotificationDialog]=useState(false);
  const [testModeOn,setTestModeOn]=useState(false), testModeRef=useRef(false);
  // View as candidate (admins only, view only): this tab shows one candidate's portal. Their snapshot is kept
  // apart from the admin's own, so the sign-in, Test mode and the assistant keep working on the admin's account.
  const [viewAs,setViewAs]=useState(null), [viewSnapshot,setViewSnapshot]=useState(null), [viewError,setViewError]=useState(""), viewAsRef=useRef(null), viewOpenedRef=useRef(false);
  const client = useRef(null), snapshotRef = useRef(snapshot), mounted = useRef(false), refreshTimer = useRef(null), applicationCache = useRef(new Map()), snapshotVersion = useRef(0), refreshCoordinator = useRef(null), queryCacheRef = useRef(null);
  snapshotRef.current = snapshot;
  const notify = useCallback(message=>setToast(message),[]);
  const loadSnapshot = useCallback(async () => {
    if (!client.current || !mounted.current) return false;
    const version=snapshotVersion.current;
    const viewing=viewAsRef.current;
    if (viewing) {
      try {
        // The first load of this view is the one the server audits.
        const request=viewAsRequest(viewing,"intern.snapshot",{},false,{opened:!viewOpenedRef.current});
        const value=await client.current.request(request.method,request.params);
        if (!mounted.current || version!==snapshotVersion.current || viewAsRef.current!==viewing) return false;
        viewOpenedRef.current=true;
        setViewSnapshot(shapeSnapshot(value)); setViewError(""); setWorkspaceState(null); setReady(true); return true;
      } catch(error) {
        if (!mounted.current || version!==snapshotVersion.current) return false;
        // Not an admin: forget the view and show this account's own workspace.
        if (error?.code === "FORBIDDEN") { clearViewAs(tabStorage()); viewAsRef.current=null; setViewAs(null); setViewSnapshot(null); }
        else if (error?.code !== "UNAUTHENTICATED") { setViewError(error?.message || "Couldn't open this portal."); setWorkspaceState(null); setReady(true); return false; }
      }
    }
    try {
      const testMode=testModeRef.current && isAdminAccount(snapshotRef.current.account);
      const value=await client.current.request("intern.snapshot", testMode ? { testMode:true } : {});
      if (!mounted.current || version!==snapshotVersion.current) return false;
      const next=shapeSnapshot(value), prior=snapshotRef.current.account;
      if (internQueryScope(prior) !== internQueryScope(next.account)) { applicationCache.current.clear(); queryCacheRef.current?.clear(); }
      if(next.account?.role === "company") {
        for (const id of applicationCache.current.keys()) {
          try {
            const [record,workflow]=await Promise.all([client.current.request("application.get",{id}),client.current.request("application.workflow",{applicationId:id})]);
            if(version!==snapshotVersion.current)return false;
            applicationCache.current.set(id,record); next.data.applications=[...next.data.applications.filter(row=>row.id!==id),record]; next.data=mergeApplicationWorkflow(next.data,id,workflow);
          } catch { applicationCache.current.delete(id); }
        }
      } else applicationCache.current.clear();
      if(!mounted.current || version!==snapshotVersion.current)return false;
      setSnapshot(next); setWorkspaceState(null); setReady(true); return true;
    } catch(error) {
      if (!mounted.current || version!==snapshotVersion.current) return false;
      if(error.code === "UNAUTHENTICATED") {
        snapshotVersion.current++; applicationCache.current.clear(); queryCacheRef.current?.clear(); forgetInternToken(); setSnapshot(shapeSnapshot(null)); setWorkspaceState(null); setSessionNotice("Your session ended. Please sign in again."); client.current?.authenticate().catch(()=>{});
      } else setWorkspaceState(state=>state === "loading" ? "error" : state);
      return false;
    }
  },[]);
  if (!refreshCoordinator.current) refreshCoordinator.current=createSnapshotRefresh(loadSnapshot);
  const reload = useCallback(() => refreshCoordinator.current.request(),[]);
  const invalidateSnapshot = useCallback(() => refreshCoordinator.current.invalidate(),[]);
  const resetSnapshot = useCallback(() => refreshCoordinator.current.reset(),[]);
  // Declared before the session starts, so the first snapshot load already knows whether this tab views a candidate.
  useEffect(()=>{
    const portal=isPortalPath(window.location.pathname), storage=tabStorage();
    const id=portal ? readViewAs(storage, window.location.search) : null;
    if (!portal) clearViewAs(storage);
    viewAsRef.current=id; setViewAs(id);
  },[]);
  useEffect(()=>{
    let live=true, initializing=true, changedDuringInit=false, refreshingBackground=false, startupTimer, refreshRetryTimer, startupDelay=2000, refreshDelay=2000; mounted.current=true; clearLegacyPending();
    const instance=new InternClient({onChange:reason=>{queryCacheRef.current?.invalidate();if(initializing){if(reason!=="connected")changedDuringInit=true;return;}if(reason==="connected")void reload();else void invalidateSnapshot()},onConnection:value=>{if(live && mounted.current)setConnected(value)},onSessionChanged:()=>{snapshotVersion.current++;applicationCache.current.clear();queryCacheRef.current?.clear();if(live && mounted.current){setAuthUnavailable(false);setSnapshot(shapeSnapshot(null));setWorkspaceState(null);setSessionNotice("Your access changed. Please sign in again.")}}}); client.current=instance;
    const startSession=async()=>{
      try {
        const session=await prepareInternSession({restore:refreshInternSession,connect:()=>instance.connect(),authenticate:()=>instance.authenticate(),clear:forgetInternToken,isActive:()=>live});
        if(!live || !session)return;
        if(session.account){snapshotVersion.current++;applicationCache.current.clear();queryCacheRef.current?.clear();setSnapshot(shapeSnapshot({account:session.account}));setWorkspaceState("loading");}
        initializing=false;setAuthUnavailable(false);setAuthReady(true);setSessionReady(true);startupDelay=2000;
        if(changedDuringInit || session.account) await invalidateSnapshot(); else await reload();
      } catch { if(live){setAuthUnavailable(true);startupTimer=setTimeout(startSession,startupDelay);startupDelay=Math.min(startupDelay*2,30000);} }
      finally { if(live && mounted.current)setReady(true); }
    };
    void startSession();
    const refreshSession=async()=>{
      if (!live || !snapshotRef.current.account || refreshingBackground) return;
      refreshingBackground=true;
      try { await refreshInternSession(); await instance.authenticate(); if(live){clearTimeout(refreshRetryTimer);refreshDelay=2000;setAuthUnavailable(false);} }
      catch(error) {
        if(!live)return;
        if(error?.code === "UNAUTHENTICATED") { if(internLogoutPending())return; snapshotVersion.current++;applicationCache.current.clear();queryCacheRef.current?.clear();forgetInternToken();setAuthUnavailable(false);if(mounted.current){setSnapshot(shapeSnapshot(null));setWorkspaceState(null);setSessionNotice("Your session ended. Please sign in again.");} }
        else { setAuthUnavailable(true);clearTimeout(refreshRetryTimer);refreshRetryTimer=setTimeout(refreshSession,refreshDelay);refreshDelay=Math.min(refreshDelay*2,30000); }
      }
      finally { refreshingBackground=false; }
    };
    refreshTimer.current=setInterval(refreshSession,12*60*1000);
    return ()=>{live=false;mounted.current=false;snapshotVersion.current++;clearInterval(refreshTimer.current);clearTimeout(startupTimer);clearTimeout(refreshRetryTimer);instance.close();if(client.current===instance)client.current=null;void invalidateSnapshot();};
  },[reload,invalidateSnapshot]);
  // Sign-in is shared by every tab. When another tab signs in, signs out or switches
  // application, a signed-in tab (or one on the sign-in page) reloads to follow it.
  // Signed-out visitors elsewhere, such as someone filling in the apply form, are left alone.
  useEffect(()=>onInternSessionElsewhere(kind=>{
    const onSignInPage=window.location.pathname.startsWith("/intern/login");
    if(snapshotRef.current.account || (kind==="signed-in" && onSignInPage)) window.location.reload();
  }),[]);
  useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(""),4500);return()=>clearTimeout(timer)},[toast]);
  const call=useCallback(async(method,params={},write=true)=>{
    const viewing=viewAsRef.current;
    if (viewing) {
      // View only: reads on the server's list are made as the candidate; nothing else leaves this tab.
      const request=viewAsRequest(viewing,method,params,write);
      if (!request) { if (write) setToast(VIEW_ONLY_MESSAGE); return viewOnlyFailure(); }
      try { return {ok:true,data:await client.current.request(request.method,request.params,false)}; }
      catch(error) { return internCommandFailure(error); }
    }
    try {
      const actor=snapshotRef.current.account;
      // In Test mode an admin's requests ask for test accounts only (the server checks the role too).
      const scoped=testModeRef.current && isAdminAccount(actor) ? { ...params, testMode:true } : params;
      const data=await client.current.request(method,scoped,write);
      if (internQueryScope(actor) !== internQueryScope(snapshotRef.current.account)) return { ok:false, error:"Your session changed. Reload this view." };
      if(write) {
        queryCacheRef.current?.invalidate();
        if(canRefreshInternWriteInBackground(method)) {
          if(canReconcileInternWrite(method)) { snapshotVersion.current++; setSnapshot(old=>reconcileInternWrite(old,actor,method,params,data)); }
          void invalidateSnapshot();
        } else await invalidateSnapshot();
      }
      return {ok:true,data};
    } catch(error) { return internCommandFailure(error); }
  },[invalidateSnapshot]);
  const testMode = testModeOn && isAdminAccount(snapshot.account);
  const queryScope = viewAs ? `view-as:${viewAs}` : internQueryScope(snapshot.account, testMode);
  // Restore this tab's Test mode once we know the account is an admin; drop it for anyone else.
  useEffect(() => {
    const on = isAdminAccount(snapshot.account) && readTestMode();
    if (on === testModeRef.current) return;
    testModeRef.current = on; setTestModeOn(on);
    applicationCache.current.clear(); queryCacheRef.current?.clear(); void invalidateSnapshot();
  }, [snapshot.account, invalidateSnapshot]);
  const setTestMode = useCallback(on => {
    const next = Boolean(on) && isAdminAccount(snapshotRef.current.account);
    try { if (next) sessionStorage.setItem(TEST_MODE_KEY, "on"); else sessionStorage.removeItem(TEST_MODE_KEY); } catch { /* storage unavailable */ }
    if (next === testModeRef.current) return;
    testModeRef.current = next; setTestModeOn(next);
    applicationCache.current.clear(); queryCacheRef.current?.clear(); snapshotVersion.current++;
    void invalidateSnapshot();
  }, [invalidateSnapshot]);
  const queryCache = useMemo(() => {
    const cache = createInternQueryCache((method, params) => call(method, params, false));
    cache.setScope(queryScope);
    return cache;
  }, [call, queryScope]);
  queryCacheRef.current = queryCache;
  // Effect cleanup is also replayed by React Strict Mode. Clear pending data
  // without permanently disabling the cache that the replay will reuse.
  useEffect(() => () => queryCache.clear(), [queryCache]);
  const signIn=useCallback(async({email,password,returnTo})=>{queryCacheRef.current?.clear();try {const result=await internAuth("login",{email,password});snapshotVersion.current++;await client.current.authenticate();snapshotVersion.current++;applicationCache.current.clear();setSnapshot(shapeSnapshot({account:result.account}));setWorkspaceState("loading");setSessionNotice("");void resetSnapshot();return {ok:true,role:result.account.role,redirect:safeRedirect(returnTo,result.account.role)};}catch(error){return {ok:false,error:error?.message || "Unable to sign in."}}},[resetSnapshot]);
  const signOut=useCallback(async()=>{queryCacheRef.current?.clear();snapshotVersion.current++;setWorkspaceState(null);try{await internAuth("logout")}catch{}forgetInternToken();try{await client.current?.authenticate()}catch{}setSnapshot(shapeSnapshot(null));setQuery("");await resetSnapshot()},[resetSnapshot]);
  const verifyMagicLink=useCallback(async(token)=>{queryCacheRef.current?.clear();try{const result=await internAuth("verify-magic-link",{token});snapshotVersion.current++;await client.current?.authenticate();snapshotVersion.current++;applicationCache.current.clear();setSnapshot(shapeSnapshot({account:result.account}));setWorkspaceState("loading");setSessionNotice("");void resetSnapshot();return {ok:true,role:result.account.role,redirect:"/intern/portal"};}catch(error){return internCommandFailure(error);}},[resetSnapshot]);
  const requestMagicLink=useCallback(async(email)=>{try{const result=await internAuth("magic-link",{email});return {ok:true,message:result?.message||"A sign-in link has been sent to your email."};}catch(error){return {ok:false,error:error?.message||"Unable to send sign-in link. Please try again."};}},[]);
  const commands=useMemo(()=>({
    // Each email can submit one application; repeated requests with a new key are rejected.
    submitApplication:async payload=>{
      // One plain HTTPS request, independent of the signed-in dashboard's WebSocket.
      try { const data=await submitApplication(payload); void invalidateSnapshot(); return {ok:true,data}; }
      catch(error) { return internCommandFailure(error); }
    },
    saveAutomatedEmail:template=>call("automatedEmail.save",{id:template.id,subject:template.subject,body:template.body}), previewAutomatedEmail:template=>call("automatedEmail.preview",{id:template.id,subject:template.subject,body:template.body},false), resetAutomatedEmail:id=>call("automatedEmail.reset",{id}), viewAutomatedEmail:id=>call("automatedEmail.view",{id},false),
    sendCustomEmail:payload=>call("customEmail.send",payload), getCustomEmailStatus:campaignId=>call("customEmail.status",{campaignId},false), getLatestCustomEmailStatus:()=>call("customEmail.latest",{},false), revokeApplicationInvite:id=>call("invite.revoke",{id}), createApplicationInvite:payload=>call("invite.create",payload), reissueApplicationInvite:id=>call("invite.reissue",{id}), listApplicationInvites:params=>call("invite.list",params,false),
    listStaff:params=>call("staff.list",params,false), createStaff:params=>call("staff.create",params),inviteStaff:params=>call("staff.invite",params),resendStaffInvite:id=>call("staff.resendInvite",{id}), updateStaff:params=>call("staff.update",params), resetStaffPassword:params=>call("staff.resetPassword",params), listRoles:()=>call("role.list",{},false), createRole:params=>call("role.create",params), updateRole:params=>call("role.update",params), listStaffAudit:params=>call("audit.list",params,false),
    listInterns:params=>call("intern.list",params,false), getProjectPlan:projectId=>call("project.plan.get",{projectId},false),saveProjectPlan:(projectId,markdown,revision,visibleToInterns)=>call("project.plan.save",{projectId,markdown,revision,visibleToInterns}),saveProjectLink:(projectId,link,forIntern)=>call("project.link.save",{projectId,link,...(forIntern?{forIntern}:{})}),teamCommand:(method,params)=>call(method,params),warningCommand:(method,params)=>call(method,params),acknowledgeWarning:(id,response)=>call("warnings.acknowledge",{id,...(response?{response}:{})}),submitWorklog:update=>call("worklog.submit",update),teamRead:(method,params)=>call(method,params,false),programCommand:(method,params)=>call(method,params),programRead:(method,params)=>call(method,params,false),publicAssignmentCommand:(method,params)=>call(method,params),deleteProjectLink:(projectId,linkId,forIntern,expectedVersion)=>call("project.link.delete",{projectId,linkId,expectedVersion,...(forIntern?{forIntern}:{})}),removeProjectMember:(projectId,applicationId,work)=>call("project.removeMember",{projectId,applicationId,work}),setRepositoryAccess:(projectId,linkId,applicationId,status)=>call("project.link.access",{projectId,linkId,applicationId,status}),setRepositoryOverrides:(projectId,linkId,applicationIds,change)=>call("project.link.overrides",{projectId,linkId,applicationIds,...(change==="reset"?{reset:true}:{change})}),setLinkMembers:(projectId,linkId,change)=>call("project.link.members",{projectId,linkId,...change}),repositoryHistory:(projectId,linkId)=>call("project.link.history",{projectId,linkId},false),githubAdopt:(projectId,linkId,applicationId)=>call("github.adopt",{projectId,linkId,applicationId}),githubConnectUrl:()=>call("github.connectUrl",{}),githubConnect:(code,state)=>call("github.connect",{code,state}),githubDisconnect:()=>call("github.disconnect",{}),githubResend:(projectId,applicationId,linkId)=>call("github.resend",{projectId,applicationId,linkId}),githubRepositories:(refresh=false)=>call("github.repositories",{refresh},false),githubCheckLink:(projectId,linkId)=>call("github.checkLink",{projectId,linkId},false),githubAccounts:(refresh=false)=>call("github.accounts",{refresh},false),githubSetAccount:(account,enabled)=>call("github.setAccount",{account,enabled}),githubLinkAccount:(applicationId,login)=>call("github.linkAccount",{applicationId,login}),githubUnlinkAccount:applicationId=>call("github.unlinkAccount",{applicationId}),listProjects:params=>call("project.list",params,false), listCertificates:params=>call("certificate.list",params,false), listTasks:params=>call("task.list",params,false), listSubmissions:params=>call("submission.list",params,false), listMessages:params=>call("message.list",params,false), listNotifications:params=>call("notification.list",params,false), listApplications:params=>call("application.list",params,false), getApplication:async id=>{const [result,workflow]=await Promise.all([call("application.get",{id},false),call("application.workflow",{applicationId:id},false)]);if(!result.ok)return result;if(!workflow.ok)return workflow;applicationCache.current.clear();applicationCache.current.set(id,result.data);setSnapshot(old=>{const data={...old.data,applications:[...old.data.applications.filter(a=>a.id!==id),result.data]};return {...old,data:mergeApplicationWorkflow(data,id,workflow.data)}});return result}, getResume:applicationId=>call("application.resume",{applicationId},false), configureProgram:payload=>call("program.configure",payload), createAccountForApplication:(applicationId,password)=>call("account.createForApplication",{applicationId,password}), resetPassword:(accountId,password)=>call("account.resetPassword",{accountId,password}), changePassword:({currentPassword,newPassword})=>call("account.changePassword",{currentPassword,newPassword}),
    // Quiet status change for bulk actions: returns {ok,error} instead of toasting each failure.
    submitTestApplication:payload=>call("application.submitTest",payload),listOffers:params=>call("offer.list",params,false),pendingOnboarding:params=>call("onboarding.pending",params,false),remindOnboarding:applicationId=>call("onboarding.remind",{applicationId}),remindOnboardingAll:params=>call("onboarding.remindAll",params),previewBatchWelcome:params=>call("batchWelcome.preview",params,false),testBatchWelcome:params=>call("batchWelcome.test",params),sendBatchWelcome:params=>call("batchWelcome.send",params),sendBatchWelcomeNewcomers:params=>call("batchWelcome.sendNewcomers",params),retryBatchWelcome:params=>call("batchWelcome.retry",params),moveBatchWelcome:params=>call("batchWelcome.move",params),batchWelcomeHostLink:params=>call("batchWelcome.hostLink",params,false),extendOffers:params=>call("offer.extendMany",params),notifyExpiredOffers:params=>call("offer.notifyExpired",params),approveOnboardingMany:applicationIds=>call("onboarding.approveMany",{applicationIds}),saveHandbook:params=>call("handbook.save",params),publishHandbook:params=>call("handbook.publish",params),archiveHandbook:id=>call("handbook.archive",{id}),restoreHandbook:id=>call("handbook.restore",{id}),deleteHandbook:id=>call("handbook.delete",{id}),remindHandbook:params=>call("handbook.remind",params),duplicateHandbook:(id,schedule)=>call("handbook.duplicate",{id,schedule}),saveAttendanceSeries:params=>call("attendance.series.save",params),checkAttendanceSeries:id=>call("attendance.series.check",{id}),enableAttendanceRegistration:id=>call("attendance.series.enableRegistration",{id}),syncAttendanceRegistrations:params=>call("attendance.registrations.sync",params),setAttendanceZoomEmail:params=>call("attendance.registration.setEmail",params),openTestAccountPortal:applicationId=>call("testAccount.portalLink",{applicationId}),deleteTestAccount:params=>call("testAccount.delete",params),syncAttendanceSession:sessionId=>call("attendance.session.sync",{sessionId}),finalizeAttendanceSession:(sessionId,reason)=>call("attendance.session.finalize",{sessionId,reason}),cancelAttendanceSession:params=>call("attendance.session.cancel",params),resolveAttendanceIdentity:params=>call("attendance.resolve",params),correctAttendanceRecord:params=>call("attendance.record.correct",params),setAttendanceAutoDecisions:params=>call("attendance.series.autoDecisions",params),switchAttendanceMeetings:params=>call("attendance.series.switch",params),attendanceReport:params=>call("attendance.report",params,false),joinAttendanceMeeting:seriesId=>call("attendance.join",{seriesId},false),acknowledgeHandbook:params=>call("handbook.acknowledge",params),markHandbookRead:params=>call("handbook.read",params,false),rejectApplications:params=>call("application.rejectMany",params),listQuidlo:params=>call("quidlo.list",params,false),inviteToQuidlo:applicationIds=>call("quidlo.invite",{applicationIds}),resendQuidloInvite:applicationId=>call("quidlo.resend",{applicationId}),removeFromQuidlo:applicationId=>call("quidlo.remove",{applicationId}),syncQuidlo:()=>call("quidlo.sync",{}),slackOverview:(refresh=false)=>call("slack.overview",refresh?{refresh:true}:{},false),listSlack:params=>call("slack.list",params,false),listSlackUnmatched:params=>call("slack.unmatched",params,false),syncSlack:({confirmRemovals}={})=>call("slack.sync",confirmRemovals?{confirmRemovals:true}:{}),linkSlackAccount:(applicationId,slackUserId)=>call("slack.link",{applicationId,slackUserId}),unlinkSlackAccount:applicationId=>call("slack.unlink",{applicationId}),ignoreSlackMember:(slackUserId,ignored)=>call("slack.ignore",{slackUserId,ignored}),slackTargets:(refresh=false)=>call("slack.targets",refresh?{refresh:true}:{},false),saveSlackBatchSettings:settings=>call("slack.batches.settings",settings),createSlackBatchChannels:batch=>call("slack.batches.create",{batch}),switchSlackWorkspace:confirm=>call("slack.workspace.switch",{confirm}),listSlackRules:()=>call("slack.rules.list",{},false),saveSlackRule:rule=>call("slack.rules.save",rule),deleteSlackRule:id=>call("slack.rules.delete",{id}),createSlackChannel:({name,isPrivate})=>call("slack.channel.create",{name,isPrivate:Boolean(isPrivate)}),createSlackUserGroup:({name,handle,description})=>call("slack.usergroup.create",{name,handle,...(description?{description}:{})}),slackAccess:applicationId=>call("slack.access",{applicationId},false),setSlackAccess:({applicationId,kind,targetId,on})=>call("slack.access.set",{applicationId,kind,targetId,on:Boolean(on)}),saveSlackSettings:({inviteLink,expiresOn,autoInvite})=>call("slack.settings.save",{inviteLink:inviteLink||"",expiresOn:expiresOn||"",autoInvite:Boolean(autoInvite)}),sendSlackInvites:applicationIds=>call("slack.invite.send",{applicationIds}),saveSlackMessages:({welcome,farewell})=>call("slack.messages.saveSettings",{welcome,farewell}),sendSlackMessage:({applicationIds,channelId,text})=>call("slack.message.send",channelId?{channelId,text}:{applicationIds,text}),slackMessageStatus:id=>call("slack.message.status",{id},false),keepInSlack:(applicationId,keep)=>call("slack.keep",{applicationId,keep:Boolean(keep)}),extendApplications:(amount,unit)=>call("program.extendDeadline",{amount,unit}),setResultsShared:shared=>call("program.setResultsShared",{shared:Boolean(shared)}),createBatch:name=>call("program.createBatch",{name}),setBatchRouting:params=>call("program.setBatchRouting",params),undoBatchMove:moveId=>call("program.undoBatchMove",{moveId}),previewBatchMove:params=>call("application.moveBatch",{...params,dryRun:true},false),moveBatch:params=>call("application.moveBatch",params),bulkSetApplicationStatus:(items,status,{path}={})=>call("application.bulkUpdate",{items,status,...(path?{path}:{})}),retryEmails:ids=>call("email.retry",{ids}),emailLog:params=>call("email.log",params,false),setApplicationStatus:(id,status,version)=>call("application.update",{id,status,expectedVersion:version}),
    submitStory:story=>call("story.submit",story),withdrawStory:()=>call("story.withdraw",{}),reviewStory:(id,decision)=>call("story.review",{id,decision}),setStoryPhoto:(id,photoId)=>call("story.setPhoto",{id,photoId}),
    previewOffer:async params=>{
      const result = await call("offer.preview",params,false);
      if (!result.ok) return result;
      const policy = result.data?.policy;
      if ((params.policyProfile && params.policyProfile !== policy?.profile) ||
          (policy && !await policyMatches(policy).catch(() => false))) {
        return { ok:false, error:"The policy preview could not be verified. Refresh and review this offer again." };
      }
      return result;
    },
    listOfferVersions:applicationId=>call("offer.versions",{applicationId},false), reviseOffer:params=>call("offer.revise",params), decideOfferRevision:(applicationId,version,decision,policyConsent)=>call(`offer.revision.${decision}`,{applicationId,version,policyConsent}),
    sendOffer:(applicationId,terms)=>call("offer.send",{applicationId,...terms}),enrollDirect:(applicationId,terms)=>call("offer.enrollDirect",{applicationId,...terms}),scheduleInterview:(applicationId,details)=>call("interview.schedule",{applicationId,...details}),cancelInterview:(applicationId,reason)=>call("interview.cancel",{applicationId,reason}),acceptOffer:(applicationId,version,policyConsent)=>call("offer.accept",{applicationId,version,policyConsent}),confirmPolicy:(applicationId,version,policyConsent)=>call("offer.confirmPolicy",{applicationId,version,policyConsent}),remindOffer:(applicationId,options={})=>call("offer.remind",{applicationId,...(options.force?{force:true}:{})}),extendOffer:(applicationId,days)=>call("offer.extend",{applicationId,days}),withdrawApplication:(applicationId,reason)=>call("application.withdraw",{applicationId,reason}),assignMentor:(internId,mentorId)=>call("intern.assignMentor",{internId,mentorId}),submitFeedback:values=>call("feedback.submit",values),uploadOnboardingDocument:(applicationId,docId,attachmentId)=>call("onboarding.document",{applicationId,docId,attachmentId}),reviewOnboardingDocument:(applicationId,docId,decision,note)=>call("onboarding.reviewDocument",{applicationId,docId,decision,note}),submitCheckin:checkin=>call("checkin.submit",checkin),replyCheckin:(id,reply)=>call("checkin.reply",{id,reply}),completeResource:(resourceId,done)=>call("resource.complete",{resourceId,done}),saveResource:resource=>call("resource.save",resource),deleteResource:id=>call("resource.delete",{id}),saveView:(name,filters)=>call("view.save",{name,filters}),deleteView:id=>call("view.delete",{id}),saveTemplate:template=>call("template.save",template),deleteTemplate:id=>call("template.delete",{id}),listReviewers:()=>call("staff.reviewers",{},false),assignApplications:(applicationIds,assigneeId)=>call("application.assign",{applicationIds,assigneeId}),bookmarkApplications:(applicationIds,bookmarked)=>call("application.bookmark",{applicationIds,bookmarked}),getAiReview:applicationId=>call("application.aiReview",{applicationId},false),rerunAiReview:applicationIds=>call("application.aiReviewRerun",{applicationIds}),scoreAllApplications:()=>call("application.aiReviewBackfill",{}),getAiQueue:()=>call("application.aiQueue",{},false),saveReview:(applicationId,scores,comment)=>call("review.save",{applicationId,scores,comment}),eraseApplicant:(applicationId,confirmEmail)=>call("applicant.erase",{applicationId,confirmEmail}),correctEmail:(applicationId,email,expectedVersion,resend)=>call("application.correctEmail",{applicationId,email,expectedVersion,resend}),declineOffer:(applicationId,reason,version)=>call("offer.decline",{applicationId,reason,version}),saveOnboarding:(applicationId,details)=>call("onboarding.save",{applicationId,details}),submitOnboarding:applicationId=>call("onboarding.submit",{applicationId}),approveOnboarding:applicationId=>call("onboarding.approve",{applicationId}),updateProfile:profile=>call("profile.update",profile),assignProject:(projectId,applicationId)=>call("project.assign",{projectId,applicationId}),createTask:task=>call("task.create",task),updateTask:(id,patch)=>call("task.update",{id,patch}),deleteTask:id=>call("task.delete",{id}),remindTask:taskId=>call("task.remind",{taskId}),startTask:taskId=>call("task.start",{taskId}),submitWork:(taskId,submission)=>call("submission.create",{taskId,...submission}),reviewSubmission:(id,review)=>call("submission.review",{id,...review}),copyProjects:(projectIds,batch,dueOn)=>call("project.copyMany",{projectIds,batch,dueOn}),reviewSubmissions:(items,review)=>call("submission.reviewMany",{items,...review}),sendMessage:(applicationId,message)=>call("message.send",{applicationId,...message}),markNotificationsRead:ids=>call("notification.markRead",{ids}),completeInternship:id=>call("intern.update",{id,patch:{status:"Completed"}}),sendAnnouncement:announcement=>call("announcement.send",announcement),
    // Intern portal activity (staff views are scoped and audited by the server).
    activityFeed:params=>call("activity.feed",params,false),activityTimeline:params=>call("activity.timeline",params,false),activityExport:params=>call("activity.export",params,false),saveActivitySettings:retentionDays=>call("activity.settings.save",{retentionDays},false),saveAssistantSettings:settings=>call("assistantSettings.save",settings,false),saveStaffAssistantSettings:settings=>call("staffAssistantSettings.save",settings,false),previewAssistantVoice:({voiceId,model})=>call("assistant.voicePreview",{voiceId,model},false),acknowledgeActivityNotice:()=>call("activity.notice.acknowledge",{},false),
  }),[call,invalidateSnapshot]);
  // A person with applications to several roles works on one at a time; switching reloads the portal for it.
  const switchApplication=useCallback(async(applicationId)=>{
    if (viewAsRef.current) { setToast(VIEW_ONLY_MESSAGE); return viewOnlyFailure(); }
    try { await switchInternApplication(applicationId); } catch(error) { return internCommandFailure(error); }
    queryCacheRef.current?.clear(); applicationCache.current.clear(); snapshotVersion.current++;
    // Same token, new application: the socket must re-authenticate to follow the new application's updates.
    try { await client.current?.authenticate(true); } catch { /* the snapshot reload reports problems */ }
    await resetSnapshot();
    return {ok:true};
  },[resetSnapshot]);
  const legacy=useCallback(async(method,params,failure=false)=>{const result=await call(method,params);if(!result.ok){notify(result.error);return failure}return result.data},[call,notify]);
  const retryWorkspace=useCallback(()=>{setWorkspaceState("loading");void invalidateSnapshot()},[invalidateSnapshot]);
  const insightsChannel=useMemo(()=>({
    subscribe:()=>client.current ? client.current.request("insights.subscribe") : Promise.reject(new Error("The internship service is unavailable.")),
    unsubscribe:()=>client.current?.request("insights.unsubscribe").catch(()=>{}),
    listen:listener=>client.current ? client.current.addInsightsListener(listener) : ()=>{},
  }),[]);
  const staffEvents=useMemo(()=>({listen:listener=>client.current ? client.current.addStaffListener(listener) : ()=>{}}),[]);
  // Live intern presence for the staff activity page: subscribe (scoped and audited by the server), then listen for pushes.
  const activityChannel=useMemo(()=>({
    subscribe:params=>call("activity.subscribe",params,false),
    unsubscribe:()=>client.current?.request("activity.unsubscribe").catch(()=>{}),
    listen:listener=>client.current ? client.current.addActivityListener(listener) : ()=>{},
  }),[call]);
  // The assistant of this side of the workspace: the portal's (docs/portal-assistant.md) or, in the dashboard, the
  // staff one (docs/staff-assistant.md). Answers stream back as assistant.* events on this socket.
  const inDashboard = /^\/intern\/dashboard(\/|$)/.test(pathname || "");
  const staffAssistantChannel=useMemo(()=>({
    status:()=>call("staffAssistant.status",{},false),
    open:(fresh=false,conversationId=null)=>call("staffAssistant.open",conversationId?{conversationId}:fresh?{fresh:true}:{},false),
    list:()=>call("staffAssistant.list",{},false),
    remove:conversationId=>call("staffAssistant.delete",{conversationId},false),
    send:(conversationId,text)=>call("staffAssistant.send",{conversationId,text},false),
    cancel:turnId=>call("staffAssistant.cancel",{turnId},false),
    // Approving a card makes the change under the person's own name, so the workspace reloads afterwards.
    approve:(actionId,{typedText,version,file}={})=>call("staffAssistant.approve",{actionId,version,...(typedText?{typedText}:{}),...(file?{file}:{})},true),
    reject:actionId=>call("staffAssistant.reject",{actionId},false),
    forget:()=>call("staffAssistant.forget",{},false),
    feedback:(turnId,{rating,reason,comment}={})=>call("staffAssistant.feedback",{turnId,rating:rating??null,...(reason?{reason}:{}),...(comment?{comment}:{})},false),
    listen:listener=>client.current ? client.current.addAssistantListener(listener) : ()=>{},
  }),[call]);
  const portalAssistantChannel=useMemo(()=>({
    status:()=>call("assistant.status",{},false),
    open:(fresh=false,conversationId=null)=>call("assistant.open",conversationId?{conversationId}:fresh?{fresh:true}:{},false),
    list:()=>call("assistant.list",{},false),
    remove:conversationId=>call("assistant.delete",{conversationId},false),
    send:(conversationId,text)=>call("assistant.send",{conversationId,text},false),
    help:(conversationId,kind,context)=>call("assistant.help",{conversationId,kind,context},false),
    cancel:turnId=>call("assistant.cancel",{turnId},false),
    forget:()=>call("assistant.forget",{},false),
    // Approving a card makes the change in the portal, so the workspace reloads afterwards.
    approve:(actionId,{typedText,edits}={})=>call("assistant.approve",{actionId,...(typedText?{typedText}:{}),...(edits&&Object.keys(edits).length?{edits}:{})},true),
    reject:actionId=>call("assistant.reject",{actionId},false),
    // Thumbs up or down on an answer; rating null takes it back.
    // Read aloud in the voice an admin chose (MP3 from the server); the panel falls back to the browser's voices.
    speak:turnId=>call("assistant.speak",{turnId},false),
    feedback:(turnId,{rating,reason,comment}={})=>call("assistant.feedback",{turnId,rating:rating??null,...(reason?{reason}:{}),...(comment?{comment}:{})},false),
    listen:listener=>client.current ? client.current.addAssistantListener(listener) : ()=>{},
  }),[call]);
  const assistantChannel = inDashboard ? staffAssistantChannel : portalAssistantChannel;
  // The launcher and contextual buttons share the server's availability decision.
  const [assistantStatus, setAssistantStatus] = useState(null);
  const [assistantDraft, setAssistantDraft] = useState(null);
  const inPortal = isPortalPath(pathname);
  // Leaving the view goes back to the applicant's page with a fresh load, so nothing of the candidate's view remains.
  const exitViewAs=useCallback(()=>{
    const id=viewAsRef.current; clearViewAs(tabStorage());
    window.location.assign(id ? `/intern/dashboard/applications/${encodeURIComponent(id)}` : "/intern/dashboard");
  },[]);
  // Navigating out of the portal in this tab ends the view.
  useEffect(()=>{
    if (!viewAsRef.current || inPortal) return;
    clearViewAs(tabStorage()); viewAsRef.current=null; viewOpenedRef.current=false; setViewAs(null); setViewSnapshot(null); setViewError("");
    queryCacheRef.current?.clear(); void resetSnapshot();
  },[inPortal,resetSnapshot]);
  const viewing = Boolean(viewAs && inPortal);
  const shown = viewing ? (viewSnapshot || shapeSnapshot(null)) : snapshot;
  const assistantScope = inPortal && snapshot.account?.role === "intern" && snapshot.my.application?.id ? queryScope
    : inDashboard && snapshot.account?.role === "company" && snapshot.account.staffRole ? queryScope : null;
  const [assistantCheck, setAssistantCheck] = useState(0);
  /** After an admin changes the assistant's settings: show or hide it without a reload. */
  const recheckAssistant = useCallback(() => setAssistantCheck(count => count + 1), []);
  const assistantAvailable = Boolean(assistantScope && assistantStatus?.scope === assistantScope && assistantStatus.available);
  useEffect(() => {
    if (!assistantScope || !connected) return undefined;
    let live = true;
    assistantChannel.status().then(result => {
      if (live && result.ok) setAssistantStatus({ scope: assistantScope, available: Boolean(result.data?.available) });
    });
    return () => { live = false; };
  }, [assistantChannel, assistantScope, connected, assistantCheck]);
  const openAssistant = useCallback((prompt, trigger) => {
    if (assistantAvailable) setAssistantDraft({ scope: assistantScope, prompt, trigger });
  }, [assistantAvailable, assistantScope]);
  const consumeAssistantDraft = useCallback(draft => setAssistantDraft(current => current === draft ? null : current), []);
  // A portal tab's presence ({state, path}); the client only sends it while signed in as an intern.
  const presence=useMemo(()=>({report:frame=>client.current?.reportPresence(frame) ?? false}),[]);
  const value={...shown,viewer:viewing ? snapshot.account : null,viewAs:viewing ? {applicationId:viewAs,name:viewSnapshot?.my?.application?.name || viewSnapshot?.account?.name || "",error:viewError} : null,exitViewAs,switchApplication,testMode,setTestMode,insightsChannel,staffEvents,activityChannel,assistantChannel,assistantAvailable,assistantScope,recheckAssistant,openAssistant,assistantDraft:assistantDraft?.scope===assistantScope?assistantDraft:null,consumeAssistantDraft,presence,queryCache,seed:{metrics:[],metricsByRange:{}},ready,authReady,sessionReady,authUnavailable,connected,workspaceState,retryWorkspace,session:shown.account ? {role:shown.account.role,accountId:shown.account.id}:null,sessionNotice,demoAccounts:[],commands,signIn,verifyMagicLink,requestMagicLink,signOut:viewing ? exitViewAs : signOut,requestPasswordReset:async(email)=>{try{const result=await internAuth("request-password-reset",{email});return {ok:true,message:result?.message||"Password reset instructions sent."};}catch(error){return {ok:false,error:error?.message||"Unable to send reset link. Please try again."};}},resetPassword:async({token,password})=>{try{await internAuth("reset-password",{token,password});return {ok:true};}catch(error){return {ok:false,error:error?.message||"Unable to reset password. The link may have expired."};}},notify,toast,dismissToast:()=>setToast(""),query,setQuery,dateRange,setDateRange,notificationDialog,setNotificationDialog,
    updateApplication:(id,patch,version)=>legacy("application.update",{id,patch,expectedVersion:version ?? snapshotRef.current.data.applications.find(a=>a.id===id)?.version}),updateIntern:(id,patch)=>legacy("intern.update",{id,patch}),createProject:project=>legacy("project.create",{project},null),updateProject:(id,patch)=>legacy("project.update",{id,patch}),deleteProject:id=>legacy("project.delete",{id}),generateCertificates:internIds=>legacy("certificate.generate",{internIds},[]),updateSettings:patch=>legacy("settings.update",{patch}),addActivity:entry=>legacy("activity.add",entry),markNotificationsRead:()=>commands.markNotificationsRead(snapshotRef.current.my.notifications.map(n=>n.id)),resetDemo:async()=>{notify("Demo data is not used by the internship service.");return false},reload};
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useInternship(){const context=useContext(Context);if(!context)throw new Error("useInternship must be inside InternshipProvider");return context}
export function RoleGuard({ role, children }) {
  const { sessionReady, authUnavailable, account, sessionNotice, connected, viewAs, viewer, exitViewAs, retryWorkspace } = useInternship();
  const router = useRouter(), pathname = usePathname();
  // An admin viewing a candidate's portal: the admin's own sign-in is what lets them in.
  const viewing = role === "intern" && Boolean(viewAs);
  const signedIn = viewing ? viewer : account;
  useEffect(() => {
    if (!sessionReady || !connected || authUnavailable) return;
    if (!signedIn) {
      const target = pathname + (typeof window !== "undefined" ? window.location.search : "");
      router.replace(`/intern/login?role=${viewing ? "company" : role}&returnTo=${encodeURIComponent(target)}${sessionNotice ? "&notice=session" : ""}`);
    } else if (!viewing && account.role !== role) router.replace(account.role === "company" ? "/intern/dashboard" : "/intern/portal");
  }, [sessionReady, connected, authUnavailable, signedIn, viewing, account, role, pathname, router, sessionNotice]);
  if (viewing && viewAs.error) {
    return <div className={styles.loading}><strong role="alert">{viewAs.error}</strong><p>Nothing in their portal was changed.</p><div className={styles.actions}><button type="button" onClick={retryWorkspace}>Try again</button><button type="button" onClick={exitViewAs}>Back to the applicant</button></div></div>;
  }
  // Authentication is the boundary. The persistent shell owns snapshot loading,
  // so a verified session can see navigation before its workspace data arrives.
  if (!sessionReady || !connected || authUnavailable || !signedIn || account?.role !== role) {
    const unavailable = authUnavailable || (sessionReady && !connected);
    return <div className={styles.loading}>{unavailable ? <strong role="alert">Internship service unavailable</strong> : <LoadingIndicator label={viewing ? "Opening their portal…" : "Opening your workspace…"} />}<p>{unavailable ? "Check your connection. We will reconnect automatically." : viewing ? "View only" : sessionReady ? "Taking you to the right place…" : "Restoring your session…"}</p></div>;
  }
  return children;
}
