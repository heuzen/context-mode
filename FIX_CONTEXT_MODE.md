# Fix: Knowledge Base DB lands in /tmp instead of .context-mode/

## Problem

`ctx_execute`, `ctx_fetch_and_index`, and all indexing operations store the FTS5 SQLite DB in `/tmp/context-mode-{PID}.db` instead of the project's `.context-mode/` directory.

## Root Cause

**File:** `server.bundle.mjs` (marketplace plugin)
**Location:** singleton factory function `is()` (~byte offset 406379)

```js
// Current (minified names):
// ea  = KnowledgeBase class
// Hn  = singleton instance
// Ny  = path.join, zy = os.tmpdir
function is(){return Hn||(Hn=new ea),ZO(Hn),Hn}
```

The `ea` constructor accepts an optional `dbPath` argument:

```js
constructor(e){
  let r=Py();
  this.#t = e ?? Ny(zy(), `context-mode-${process.pid}.db`);
  // ...creates FTS5 tables at this.#t
}
```

`new ea` is called with **no arguments** → always falls back to `/tmp/`.

## Available Context

- `process.env.CLAUDE_PROJECT_DIR` is set and used 2 lines above the `is()` function
- Project-level `context-mode.json` has `"storage_dir": ".context-mode"` but is never read for the DB path
- `mkdirSync` (aliased `sO`/`da`) and `readFileSync` (aliased `Mn`) are already imported

## Fix

Replace the `is()` function body so it resolves `dbPath` from project config before instantiation:

```js
function is(){
  if(!Hn){
    let dbPath;
    let projDir=process.env.CLAUDE_PROJECT_DIR;
    if(projDir){
      try{
        let cfg=JSON.parse(Mn(Ny(projDir,"context-mode.json"),"utf-8"));
        if(cfg.storage_dir){
          let dir=Ny(projDir,cfg.storage_dir);
          sO(dir,{recursive:true});
          dbPath=Ny(dir,`context-mode-${process.pid}.db`);
        }
      }catch{}
    }
    Hn=new ea(dbPath);
  }
  ZO(Hn);
  return Hn;
}
```

**Minified aliases** (ClaudeCodeAdapter scope): `Mn`=readFileSync, `Ny`=path.join, `sO`=mkdirSync, `ea`=KnowledgeBase, `Hn`=singleton, `ZO`=session event indexer.

## Verification

After patching, restart Claude Code and run any `ctx_execute` call, then:

```bash
ls -la .context-mode/context-mode-*.db
# Should show the DB file here instead of /tmp/
```
