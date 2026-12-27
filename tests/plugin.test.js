const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const src = fs.readFileSync("plugin/main.js", "utf8");
const env = {module:{},require:()=>({Modal:class{},Plugin:class{}})};
vm.runInNewContext(src+"\nmodule.exports={guard:emptyTarget,finish:finishDownload};",env);
const {guard,finish} = env.module.exports;
function target() {
    const settings={isConfigured:false,liveSync:false};
    const live={manifest:{version:"1.0.58"},core:{settings,services:{
        setting:{savePartialSettings:async v=>Object.assign(settings,v)},control:{applySettings:async()=>{}}
    }}};
    return {
        plugins:{plugins:{"obsidian-livesync":live},enabledPlugins:new Set(),disablePlugin:async()=>{},enablePlugin:async()=>{}},
        vault:{getFiles:()=>[],getMarkdownFiles:()=>[]}
    };
}

test("pairing refuses non-empty or configured vaults and unsupported builds",()=>{
    const a=target(),p=guard(a);
    a.vault.getFiles=()=>[{name:"personal.pdf"}];
    assert.throws(()=>guard(a));
    a.vault.getFiles=()=>[];
    p.core.settings.isConfigured=true;
    assert.throws(()=>guard(a));
    p.core.settings.isConfigured=false;
    p.manifest.version="other";
    assert.throws(()=>guard(a));
});

test("resume waits for a paired encrypted vault and Markdown",async()=>{
    const a=target(),s=guard(a).core.settings;
    Object.assign(s,{isConfigured:true,couchDB_USER:"portal-1-demo",encrypt:true,couchDB_CustomHeaders:"example"});
    assert.equal(await finish(a),false);
    a.vault.getMarkdownFiles=()=>[{name:"INDEX.md"}];
    assert.equal(await finish(a),true);
    assert.equal(s.liveSync,true);
});
