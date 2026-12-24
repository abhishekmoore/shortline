import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
export class Store {
 readonly db:Database.Database;
 constructor(){const dir=path.dirname(config.DATABASE_PATH);if(dir!=="."&&!fs.existsSync(dir))fs.mkdirSync(dir,{recursive:true});this.db=new Database(config.DATABASE_PATH);this.db.pragma("journal_mode=WAL");this.db.exec(`
 CREATE TABLE IF NOT EXISTS scans(id INTEGER PRIMARY KEY AUTOINCREMENT,symbol TEXT NOT NULL,decision TEXT NOT NULL,report_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS global_position_lock(id INTEGER PRIMARY KEY CHECK(id=1),locked INTEGER NOT NULL DEFAULT 0,owner TEXT,updated_at TEXT);
 INSERT OR IGNORE INTO global_position_lock(id,locked) VALUES(1,0);
 `);}
 save(symbol:string,decision:string,report:unknown){this.db.prepare("INSERT INTO scans(symbol,decision,report_json) VALUES(?,?,?)").run(symbol,decision,JSON.stringify(report));}
 acquirePositionLock(owner:string){return this.db.prepare("UPDATE global_position_lock SET locked=1,owner=?,updated_at=CURRENT_TIMESTAMP WHERE id=1 AND locked=0").run(owner).changes===1;}
 releasePositionLock(){this.db.prepare("UPDATE global_position_lock SET locked=0,owner=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=1").run();}
 status(){return this.db.prepare("SELECT locked,owner,updated_at FROM global_position_lock WHERE id=1").get();}
}
