let loginSession = "";
const el = id => document.getElementById(id);
const challenge = location.hash.slice(1);

const message = value => { el("status").textContent = value; };

async function api(op, data = {}) {
    const result = await fetch("/api/" + op, {
        method: "POST", headers: {"Content-Type": "application/json", ...(loginSession ? {Authorization:"Bearer "+loginSession} : {})},
        body: JSON.stringify(data), cache: "no-store"
    });
    if (!result.ok) throw Error(result.status === 401 ? "登入已過期，請重新載入。" :
        "未能完成。請核對帳戶，或者由 Obsidian 重新開始配對。");
    return result.json();
}

function action(parent, title, fn, style = "") {
    const btn = document.createElement("button");
    btn.textContent = title;
    btn.className = style;
    btn.onclick = async () => {
        btn.disabled = true;
        try { await fn(); }
        catch (e) { message(e.message); }
        finally { btn.disabled = false; }
    };
    parent.append(btn);
}

async function library() {
    el("login").hidden = true;
    el("exit").hidden = false;
    el("vaults").hidden = false;
    const {vaults, devices} = await api("list");
    const target = challenge ? await api("inspect", {challenge}) : null;
    el("hint").textContent = target ? "裝置：" + target.label + "　配對碼：" + target.code :
        "揀一個筆記庫，喺新裝置嘅 Obsidian 開始配對。";
    el("choices").replaceChildren();
    for (const vault of vaults) {
        action(el("choices"), vault, async () => {
            if (!target) {
                location.href = "obsidian://vault-portal?portal=" + encodeURIComponent(location.origin)
                    + "&vault=" + encodeURIComponent(vault);
                message("請喺空白 vault 啟用 Vault Portal，再返嚟呢度揀筆記庫。");
                return;
            }
            if (!confirm("請核對 Obsidian 顯示嘅配對碼係 " + target.code + "。確定授權「"
                    + target.label + "」讀寫 " + vault + "？")) return;
            const result = await api("approve", {challenge, vault});
            if (result.full) return message("裝置名額已用完，請聯絡管理員。");
            el("vaults").hidden = true;
            el("done").hidden = false;
            message("");
        }, "choice");
    }
    el("rows").replaceChildren();
    for (const d of devices) {
        const row = document.createElement("div");
        row.className = "row";
        const label = document.createElement("span");
        label.textContent = d.label + " · " + new Date(d.claimed * 1000).toLocaleDateString();
        row.append(label);
        action(row, "撤銷", async () => {
            if (!confirm("停止呢部裝置後續同步？已下載嘅內容會保留。")) return;
            await api("revoke", {slot:d.slot});
            row.remove();
        });
        el("rows").append(row);
    }
    if (!devices.length) el("rows").textContent = "暫時未有經網站配對嘅裝置。";
}

async function start() {
    const session = await api("session");
    if (session.signedIn) return library();
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.onerror = () => message("無法載入 Google 登入，請檢查網絡再重新載入。");
    script.onload = () => {
        google.accounts.id.initialize({
            client_id: session.client, nonce:session.nonce,
            callback: async ({credential}) => {
                try {
                    loginSession = (await api("login", {credential})).session;
                    await library();
                } catch (e) { message(e.message); }
            }
        });
        google.accounts.id.renderButton(el("google"), {theme:"outline", size:"large", shape:"pill"});
    };
    document.head.append(script);
}
el("exit").onclick = async () => {await api("logout"); location.reload();};
el("again").onclick = () => location.reload();
start().catch(e=>message(e.message));

document.getElementById("origin").textContent=location.origin;
