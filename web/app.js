const el = id => document.getElementById(id);
const fragment = location.hash.slice(1);
const legacy = /^[a-f0-9]{64}$/.test(fragment);
const challenge = /^v2-[a-f0-9]{64}$/.test(fragment) ? fragment.slice(3) : "";
const message = value => { el("status").textContent = value; };
let loginSession = "";


const explanations = {
    login_denied: "Google 身份未獲批准。請揀返首次設定 Vault Portal 嗰個 Google 帳戶。",
    restart_login: "今次 Google 登入已過期。請重新載入再登入。",
    google_unreachable: "暫時連唔到 Google，請稍後再試。",
    browser_origin: "請用手機嘅 Safari 或 Chrome 開啟登入頁。",
    pair_expired: "登入成功。呢條配對連結已過期或已使用，請喺 Obsidian 再撳一次登入。",
    busy: "服務繁忙，請稍後再試。"
};

async function api(op, data = {}) {
    const headers = {"Content-Type": "application/json"};
    if (loginSession) headers.Authorization = "Bearer " + loginSession;
    const response = await fetch("/api/" + op, {
        method:"POST", headers, body:JSON.stringify(data), cache:"no-store",
        credentials:"same-origin"
    });
    const reply = await response.json().catch(()=>({}));
    if (!response.ok) {
        const fallback = response.status === 401 ? "網站登入已過期，請重新載入。" :
            response.status === 503 ? "Home Pi 暫時未能提供服務，請稍後重試。" :
            "未能完成「"+op+"」，請重新載入。（"+response.status+"）";
        const err = new Error(explanations[reply.error] || fallback);
        err.status=response.status;
        throw err;
    }
    return reply;
}

function action(parent, title, fn, style = "") {
    const btn = document.createElement("button");
    btn.textContent = title;
    btn.className = style;
    btn.onclick = async () => {
        btn.disabled = true;
        try { await fn(); } catch(e) { message(e.message); }
        finally { btn.disabled = false; }
    };
    parent.append(btn);
}

function launch(vault) {
    location.href="obsidian://vault-portal?portal="+encodeURIComponent(location.origin)
        +"&vault="+encodeURIComponent(vault);
    message("如果 Obsidian 冇開啟，請先喺新 vault 啟用 Vault Portal 0.2.0，再撳一次。");
}

async function handoff(vault) {
    const result = await api("handoff", {challenge,vault});
    if (result.full) throw Error("裝置名額已用完，請先聯絡管理員補充。");
    if (!/^[a-f0-9]{64}$/.test(result.grant)) throw Error("裝置授權無效。");
    const uri="obsidian://vault-portal-return?challenge="+challenge+"&grant="+result.grant;
    el("vaults").hidden=true;
    el("done").hidden=false;
    el("setup").hidden=true;
    el("back").href=uri;
    history.replaceState(null, "", "/");
    message("");
    // A mobile browser can require a real tap before switching applications.
    location.href=uri;
}

async function library() {

    el("login").hidden=true;
    el("exit").hidden=false;
    el("vaults").hidden=false;
    const {vaults,devices}=await api("list");
    el("hint").textContent="揀筆記庫，喺 Obsidian 開始同步。";
    el("choices").replaceChildren();
    el("rows").replaceChildren();
    for (const d of devices) {
        const row=document.createElement("div");
        row.className="row";
        const label=document.createElement("span");
        label.textContent=d.label+" · "+new Date(d.claimed*1000).toLocaleDateString();
        row.append(label);
        action(row,"撤銷",async()=>{
            if (!confirm("停止呢部裝置後續同步？已下載嘅內容會保留。")) return;
            await api("revoke",{slot:d.slot});
            row.remove();
        });
        el("rows").append(row);
    }
    if (!devices.length) el("rows").textContent="暫時未有經網站配對嘅裝置。";
    let target=null;
    if (legacy || challenge) {
        try { target=await api("inspect",{challenge:challenge||fragment}); }
        catch(e) {
            if (e.status!==404) throw e;
            message(explanations.pair_expired);
        }
    }
    if (challenge && target && vaults.length===1) {
        el("hint").textContent="正在連接 "+vaults[0]+"…";
        return handoff(vaults[0]);
    }
    if (target) el("hint").textContent="裝置："+target.label+" · "+target.code;
    for (const vault of vaults) {
        action(el("choices"),vault,async()=>{
            if (!target) return launch(vault);
            if (challenge) return handoff(vault);
            if (!confirm("只批准自己嘅裝置。Obsidian 配對碼係咪 "+target.code+"？")) return;
            const result=await api("approve",{challenge:fragment,vault});
            if (result.full) throw Error("裝置名額已滿。");
            message("已配對。返去 Obsidian 下載筆記。");
            el("choices").replaceChildren();
        },"choice");
    }
}

async function start() {
    const session=await api("session");
    if (session.signedIn) return library();
    if (challenge) {
        el("login").querySelector("h1").textContent="登入後同步到 Obsidian";
        el("setup").hidden=true;
    }
    const script=document.createElement("script");
    script.src="https://accounts.google.com/gsi/client";
    script.onerror=()=>message("無法載入 Google 登入。請用 Safari 或 Chrome 再試。");
    script.onload=()=>{
        google.accounts.id.initialize({
            client_id:session.client,nonce:session.nonce,
            callback:async({credential})=>{
                try {
                    message("正在驗證 Google 帳戶…");
                    const result=await api("login",{credential,state:session.state});
                    loginSession=result.session;
                    message("");
                    await library();
                } catch(e) {message(e.message);}
            }
        });
        google.accounts.id.renderButton(el("google"),{theme:"outline",size:"large",shape:"pill"});
    };
    document.head.append(script);
}

el("exit").onclick=async()=>{await api("logout");loginSession="";location.replace("/");};
el("again").onclick=()=>location.replace("/");
el("origin").textContent=location.origin;
window.addEventListener("hashchange",()=>location.reload());
start().catch(e=>message(e.message));
