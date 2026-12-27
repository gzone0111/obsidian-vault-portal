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
        throw Error("Use a new, empty vault without other sync services.");
    return plugin;
}


async function finishDownload(app) {
    const live = app.plugins.plugins[liveID];
    if (!live || live.manifest.version !== supportedBuild) return false;
    const core = live.core;
    const s = core.settings;
    if (!s.isConfigured || !s.couchDB_USER?.startsWith("portal-") ||
        !s.encrypt || s.suspendFileWatching || !s.couchDB_CustomHeaders || !app.vault.getMarkdownFiles().length ||
        app.vault.getFiles().some(f=>f.name==="flag_fetch.md")) return false;
    if (!s.liveSync) {
        await core.services.setting.savePartialSettings({liveSync:true});
        await core.services.control.applySettings();
    }
    return !!core.settings.liveSync;
}

class Pair extends Modal {
    constructor(app, portal, suggested) {
        super(app);
        this.portal = portal;
        this.suggested = suggested;
    }
    onOpen() {
        const el = this.contentEl;
        el.createEl("h2", {text:"Connect a vault"});
        el.createEl("p",{text:"Only connect to a portal you trust. It supplies your sync credentials and vault key."});
        this.site = el.createEl("input",{type:"url",placeholder:"https://your-portal.example"});
        this.site.value = this.portal;
        this.site.style.width = "100%";
        this.site.readOnly = !!this.portal;
        el.createEl("p",{text:"Device name"});
        this.device = el.createEl("input",{type:"text"});
        this.device.value = (Platform.isMobile ? "Phone" : "Computer")+" · "+this.app.vault.getName().slice(0,32);
        this.device.maxLength = 48;
        this.info = el.createEl("p");
        this.button = el.createEl("button",{text:"Sign in with Google",cls:"mod-cta"});
        this.button.onclick = () => this.start().catch(e => {
            if (!this.closed) this.info.setText(e.message);
            this.button.disabled = false;
        });
    }
    async api(op, payload) {
        const result = await requestUrl({url:this.origin+"/api/"+op,method:"POST",
            contentType:"application/json",body:JSON.stringify(payload),throw:false});
        if (result.status !== 200) throw Error("Pairing expired or denied. Start again.");
        return result.json;
    }
    async start() {
        emptyTarget(this.app);
        this.button.disabled = true;
        this.origin = originOf(this.site.value.trim());
        const secret = hex(crypto.getRandomValues(new Uint8Array(32)));
        const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
        const challenge = hex(new Uint8Array(hash));
        await this.api("start",{challenge,label:this.device.value});
        const url = this.origin+"/#"+challenge;
        this.info.setText("Approve only if the browser shows "+challenge.slice(0,8).toUpperCase()+". ");
        this.info.createEl("a",{text:"Return to sign-in",href:url,attr:{target:"_blank",rel:"noreferrer"}});
        window.open(url,"_blank");
        const expiry = Date.now()+300000;
        while (!this.closed && Date.now()<expiry) {
            await new Promise(resolve=>setTimeout(resolve,2500));
            if (this.closed) return;
            if (document.hidden) continue;
            let reply;
            try { reply=await this.api("claim",{secret}); }
            catch { this.info.setText("Connection interrupted or pairing expired. Start again."); this.button.disabled=false;return; }
            if (this.closed) return;
            if (reply.waiting) continue;
            this.confirmFetch(reply);
            return;
        }
        if (!this.closed) throw Error("Expired. Start again.");
    }
    confirmFetch({vault,settings}) {
        const el=this.contentEl;
        el.empty();
        el.createEl("h2",{text:"Download "+vault+"?"});
        el.createEl("p",{text:"From "+this.origin+" into "+this.app.vault.getName()+". LiveSync will restart Obsidian and fetch from the server."});
        const button=el.createEl("button",{text:"Download into empty vault",cls:"mod-cta"});
        const status=el.createEl("p");
        button.onclick=async()=>{
            button.disabled=true;
            try {
                const plugin=emptyTarget(this.app);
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
                // LiveSync's fetch scheduler checks the migration list even on a fresh vault.
                await this.app.plugins.plugins["vault-portal"].saveData({origin:this.origin,pendingFetch:true});
                await setup.applySetupOperation("fetch",{accepted:profile,changes:[]});
                status.setText("Follow the LiveSync download prompt. Choose Fetch, never Rebuild remote.");
            } catch(e) {
                status.setText("Setup stopped. Check the empty vault and LiveSync version before pairing again.");
            }
        };
    }
    onClose(){this.closed=true;this.contentEl.empty();}
}

module.exports = class VaultPortal extends Plugin {
    async onload() {
        const stored=await this.loadData();
        const resume = async () => {
            if (!stored?.pendingFetch) return;
            try {
                if (await finishDownload(this.app)) {
                    await this.saveData({origin:stored.origin,pendingFetch:false});
                    this.stopCheck?.();
                    new Notice("Vault Portal: LiveSync is on");
                }
            } catch { new Notice("Check your LiveSync connection before enabling continuous sync."); }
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
        const open=()=>{
            try { emptyTarget(this.app); new Pair(this.app,site).open(); }
            catch(e) { new Notice(e.message); }
        };
        this.addCommand({id:"pair",name:"Sign in and choose a vault",callback:open});
        this.addRibbonIcon("cloud","Sign in and choose a vault",open);
        this.registerObsidianProtocolHandler("vault-portal",({portal})=>{
            if (!site || portal!==site) return new Notice("Run Vault Portal: Sign in and choose a vault from your empty vault.");
            open();
        });
    }
};
