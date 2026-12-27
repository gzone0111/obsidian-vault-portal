const {Plugin, Modal, Notice, Platform, requestUrl} = require("obsidian");

const builtInOrigin = "";
const liveID = "obsidian-livesync";
const supportedBuild = "1.0.58";
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2,"0")).join("");

function originOf(input) {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.origin !== input || url.username || url.password)
        throw Error("Enter an HTTPS origin without a trailing slash.");
    return url.origin;
}

function emptyTarget(app) {
    const plugin = app.plugins.plugins[liveID];
    if (!plugin || plugin.manifest.version !== supportedBuild)
        throw Error("Enable Self-hosted LiveSync 1.0.58 in this empty vault first.");
    if (plugin.core.settings.isConfigured || app.vault.getFiles().length ||
        app.plugins.enabledPlugins.has("obsidian-git") || app.internalPlugins?.plugins?.sync?.instance?.syncing || app.internalPlugins?.plugins?.sync?.instance?.vaultID)
        throw Error("請用全新嘅空白 vault，唔好喺已經有筆記或者開咗其他同步嘅 vault 登入。");
    return plugin;
}


async function finishDownload(app) {
    const live = app.plugins.plugins[liveID];
    if (!live || live.manifest.version !== supportedBuild) return false;
    const core = live.core;
    const s = core.settings;
    if (!s.isConfigured || !s.couchDB_USER?.startsWith("portal-") ||
        !s.encrypt || s.suspendParseReplicationResult || s.suspendFileWatching || !s.couchDB_CustomHeaders || !app.vault.getMarkdownFiles().length ||
        app.vault.getFiles().some(f=>f.name==="flag_fetch.md")) return false;
    if (!s.liveSync) {
        await core.services.setting.savePartialSettings({liveSync:true});
        await core.services.control.applySettings();
    }
    if (!core.settings.liveSync) return false;
    // After the first fetch the fresh plugin can still have its pre-setup watcher.
    // Reload only LiveSync, once per initialisation, before reporting success.
    if (typeof app.plugins.disablePlugin !== "function" || typeof app.plugins.enablePlugin !== "function")
        throw Error("Obsidian plugin lifecycle unavailable.");
    await app.plugins.disablePlugin(liveID);
    await app.plugins.enablePlugin(liveID);
    const ready=app.plugins.plugins[liveID]?.core?.settings;
    return !!ready?.liveSync && ready.couchDB_USER===s.couchDB_USER &&
        !ready.suspendFileWatching && !ready.suspendParseReplicationResult;
}

// Only the verifier stays on this device. Never send the verifier or the profile to the browser.
async function deviceApi(origin,op,payload) {
    const res = await requestUrl({url:origin+"/api/"+op,method:"POST",contentType:"application/json",
        body:JSON.stringify(payload),throw:false});
    if (res.status===409 && op==="claim") return res.json;
    if (res.status!==200) throw Error(res.status===403 ? "配對已過期，請重新登入。" : "服務暫時未能連線，請再試。");
    return res.json;
}

class Pair extends Modal {
    constructor(app, owner, site) {
        super(app);
        this.owner=owner;
        this.site=site;
    }
    onOpen() {
        const el=this.contentEl;
        el.createEl("h2",{text:"登入並同步"});
        el.createEl("p",{text:"登入後會自動下載到「"+this.app.vault.getName()+"」。請保持 Obsidian 開啟。"});
        const input=el.createEl("input",{type:"url",placeholder:"https://your-portal.example"});
        input.value=this.site;
        input.hidden=!!this.site;
        this.info=el.createEl("p");
        this.button=el.createEl("button",{text:"用 Google 登入",cls:"mod-cta"});
        this.button.onclick=async()=>{
            this.button.disabled=true;
            try {
                await this.owner.begin(originOf(input.value.trim()),this);
            } catch(e) {
                this.info.setText(e.message);
                this.button.disabled=false;
            }
        };
        if (this.site && this.auto) this.button.click();
    }
    onClose(){this.contentEl.empty();}
}

async function fetchIntoEmptyVault(app,owner,origin,{vault,settings}) {
    const plugin=emptyTarget(app);
    const core=plugin.core;
        if (!settings || settings.couchDB_DBNAME!==vault || !settings.encrypt || !settings.passphrase ||
            !/^https:\/\/[a-zA-Z0-9.-]+(:\d+)?$/.test(settings.couchDB_URI))
            throw Error("Invalid vault settings.");
        // Only accept the data and protocol fields needed by LiveSync.
        const allowed="couchDB_URI couchDB_DBNAME couchDB_USER couchDB_PASSWORD couchDB_CustomHeaders passphrase usePathObfuscation encryptInternalMetadata idDerivationVersion idDerivationKey pathNormalizationVersion syncOnlyRegEx syncIgnoreRegEx hashAlg handleFilenameCaseSensitive minimumChunkSize customChunkSize useDynamicIterationCount enableCompression useEden enableChunkSplitterV2 syncMaxSizeInMB chunkSplitterVersion".split(" ");
        if (!settings.couchDB_USER?.startsWith("portal-") || !settings.couchDB_PASSWORD ||
            !settings.couchDB_CustomHeaders ||
            !settings.couchDB_CustomHeaders.split("\n").every(h=>/^CF-Access-Client-(Id|Secret): *[a-zA-Z0-9._=-]+$/i.test(h)))
            throw Error("Invalid device authorization.");
        const accepted={};
        for (const key of allowed) if (Object.hasOwn(settings,key)) accepted[key]=settings[key];
        const setup=core.modules.find(m=>m.constructor.name==="SetupManager");
        if (!setup || typeof setup.applySetupOperation!=="function") throw Error("Unsupported LiveSync build.");
        Object.assign(accepted,{remoteType:"",useRequestAPI:true,encrypt:true,acceptUnencryptedContent:false,
            liveSync:true,syncInternalFiles:false,suspendFileWatching:false,isConfigured:true,
            writeCredentialsForSettingSync:false,settingSyncFile:""});
        const profile = {...core.settings, ...accepted, remoteConfigurations:{}};
        core.services.setting.adjustSettings(profile);
        const rebuilder=core.rebuilder;
        if(typeof setup.saveConfiguredSetup!=="function" || typeof rebuilder?.fetchLocal!=="function")
            throw Error("Unsupported LiveSync setup service.");
        // Only fetch into an unused local vault. Remote rebuild is never selected.
        emptyTarget(app);
        await owner.saveData({origin,pendingFetch:true});
        await setup.saveConfiguredSetup({accepted:profile,changes:[]});
        if (app.vault.getFiles().length || !core.settings.couchDB_USER?.startsWith("portal-"))
            throw Error("Setup target changed.");
        await rebuilder.fetchLocal(false,true,true);
        if (!await finishDownload(app)) throw Error("等首次下載完成後再執行 Finish initial download。");
        await owner.saveData({origin,pendingFetch:false});
}

module.exports = class VaultPortal extends Plugin {
    async begin(origin,modal) {
        emptyTarget(this.app);
        if (this.running) throw Error("同步緊，請稍候。");
        const secret=hex(crypto.getRandomValues(new Uint8Array(32)));
        const challenge=hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret))));
        const label=(Platform.isMobile?"Phone":"Computer")+" · "+this.app.vault.getName().slice(0,31);
        await deviceApi(origin,"start",{challenge,label,flow:"return"});
        await this.saveData({origin,pending:{challenge,secret,until:Date.now()+900000}});
        const link=origin+"/#v2-"+challenge;
        modal.info.setText("等待瀏覽器登入。");
        modal.info.createEl("a",{text:"開啟 Google 登入頁",href:link,attr:{target:"_blank",rel:"noreferrer"}});
        modal.button.setText("重新登入");
        modal.button.disabled=false;
        window.open(link,"_blank");
    }

    async receive({challenge,grant}) {
        if (this.running || !/^[a-f0-9]{64}$/.test(challenge||"") ||
            !/^[a-f0-9]{64}$/.test(grant||"")) return;
        this.running=true;
        try {
            const state=await this.loadData();
            const pending=state?.pending;
            if (!pending || pending.challenge!==challenge || Date.now()>pending.until ||
                (builtInOrigin && state.origin!==builtInOrigin))
                return new Notice("連結過期或打開咗另一個 vault，請喺原本嘅空白 vault 再試。");
            emptyTarget(this.app);
            this.modal?.close();
            const origin=originOf(state.origin);
            const reply=await deviceApi(origin,"claim",{secret:pending.secret,grant});
            if (!reply.settings) throw Error("未完成授權，請再登入。");
            await this.saveData({origin});
            new Notice("已登入，正下載筆記。請保持 Obsidian 開啟。");
            await fetchIntoEmptyVault(this.app,this,origin,reply);
            new Notice("已連接 "+reply.vault+"，即時同步已開啟。");
        } catch(e) {
            // Never surface third-party error messages containing credentials.
            new Notice("未能完成同步。請檢查 LiveSync 連線；如果已開始下載，請勿重新配對。",10000);
        } finally { this.running=false; }
    }

    async onload() {
        const stored=await this.loadData();
        let resuming=false;
        const resume = async () => {
            if (!stored?.pendingFetch || resuming) return;
            resuming=true;
            try {
                if (await finishDownload(this.app)) {
                    await this.saveData({origin:stored.origin,pendingFetch:false});
                    this.stopCheck?.();
                    new Notice("Vault Portal: LiveSync is on");
                }
            } catch { this.stopCheck?.(); new Notice("同步服務未啟動，請重新開啟 Obsidian。"); }
            finally { resuming=false; }
        };
        if (stored?.pendingFetch) {
            this.app.workspace.onLayoutReady(()=>{
                let checks=0;
                const timer=window.setInterval(()=>{
                    if (++checks>120) return window.clearInterval(timer);
                    void resume();
                },5000);
                this.stopCheck=()=>window.clearInterval(timer);
                this.registerInterval(timer);
            });
        }
        this.addCommand({id:"resume",name:"Finish initial download",callback:async()=>{
            if (!(await this.loadData())?.pendingFetch) return new Notice("No pending download.");
            if (await finishDownload(this.app)) {
                await this.saveData({origin:site,pendingFetch:false});
                new Notice("Continuous sync enabled.");
            } else new Notice("Let LiveSync fetch the initial vault first.");
        }});
        const site=builtInOrigin || stored?.origin || "";
        const open=(auto=false)=>{
            try { emptyTarget(this.app); this.modal?.close(); this.modal=new Pair(this.app,this,site); this.modal.auto=auto===true; this.modal.open(); }
            catch(e) { new Notice(e.message); }
        };
        if (builtInOrigin && !stored?.origin && !stored?.pendingFetch) {
            this.app.workspace.onLayoutReady(()=>{
                try { emptyTarget(this.app); } catch { return; }
                if (!this.modal && !this.running && (!stored?.pending || stored.pending.until<Date.now())) open();
            });
        }
        this.addCommand({id:"pair",name:"Sign in and choose a vault",callback:()=>open(true)});
        this.addRibbonIcon("cloud","Sign in and choose a vault",()=>open(true));
        this.registerObsidianProtocolHandler("vault-portal-return",params=>{
            this.app.workspace.onLayoutReady(()=>void this.receive(params));
        });
        this.registerObsidianProtocolHandler("vault-portal",({portal})=>{
            if (!site || portal!==site) return new Notice("Run Vault Portal: Sign in and choose a vault from your empty vault.");
            open(true);
        });
    }
};
