import type Database from "better-sqlite3";

export const visualTagReviewsSchema = `
CREATE TABLE IF NOT EXISTS image_tag_reviews(
  asset_id TEXT NOT NULL REFERENCES image_assets(id) ON DELETE CASCADE,
  reviewed_at TEXT NOT NULL,
  dictionary_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(asset_id,dictionary_id)
);
`;

/** Older collections only saved the last selected dictionary for each database. */
export function scopeLegacyVisualTags(db: Database.Database) {
  const dictionaries = `
    SELECT visual.id visual_id,visual.database_id,dictionary.id dictionary_id
    FROM db_columns visual
    JOIN db_columns dictionary ON dictionary.id=json_extract(visual.config_json,'$.visualTagsDictionary')
      AND dictionary.database_id=visual.database_id
    WHERE visual.type='multi_select' AND json_extract(visual.config_json,'$.visualTags')=1
      AND dictionary.type IN ('select','multi_select','status')
      AND coalesce(json_extract(dictionary.config_json,'$.visualTags'),0)=0
      AND (dictionary.type<>'multi_select' OR coalesce(json_extract(dictionary.config_json,'$.heritage'),0)=0)
  `;
  db.exec(`
    UPDATE db_select_options SET visual_tag_dictionary_id=d.dictionary_id
    FROM (${dictionaries}) d WHERE column_id=d.visual_id;
    UPDATE image_tag_reviews SET dictionary_id=d.dictionary_id
    FROM image_assets a JOIN (${dictionaries}) d ON a.database_id=d.database_id
    WHERE asset_id=a.id;
  `);
}

// EAV tables adapted from Nodus migrations 51–53, with file-backed image assets.
export const schema = `
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS imago_schema(version INTEGER NOT NULL);
INSERT INTO imago_schema SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM imago_schema);
CREATE TABLE IF NOT EXISTS db_databases(id TEXT PRIMARY KEY,short_id TEXT UNIQUE NOT NULL,name TEXT NOT NULL,icon TEXT,position INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS db_columns(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,name TEXT NOT NULL,type TEXT NOT NULL,position INTEGER NOT NULL,config_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS columns_database ON db_columns(database_id,position);
CREATE TABLE IF NOT EXISTS db_select_options(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,label TEXT NOT NULL,color TEXT,position INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,visual_tag_dictionary_id TEXT);
CREATE INDEX IF NOT EXISTS options_column ON db_select_options(column_id,position);
CREATE TABLE IF NOT EXISTS db_rows(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,position INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS rows_database ON db_rows(database_id,position,id);
CREATE TABLE IF NOT EXISTS db_cells(row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,value_text TEXT,value_type TEXT,value_number REAL,value_integer INTEGER,value_date TEXT,value_json TEXT,value_reference TEXT,PRIMARY KEY(row_id,column_id));
CREATE INDEX IF NOT EXISTS cells_column ON db_cells(column_id,value_text);
CREATE INDEX IF NOT EXISTS cells_number ON db_cells(column_id,value_number);
CREATE TABLE IF NOT EXISTS image_assets(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,file_name TEXT NOT NULL,original_path TEXT NOT NULL,managed INTEGER NOT NULL,content_hash TEXT NOT NULL,bytes INTEGER NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,metadata_json TEXT NOT NULL,description TEXT,position INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,UNIQUE(row_id,column_id,content_hash));
CREATE INDEX IF NOT EXISTS assets_database ON image_assets(database_id,row_id);
CREATE INDEX IF NOT EXISTS assets_hash ON image_assets(content_hash);
-- Documents of a «Documentos» property. Their text belongs to the file, by
-- content: a book attached to two records is converted once. Each page is
-- kept as it is read, so a long conversion resumes where it stopped.
CREATE TABLE IF NOT EXISTS document_assets(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,file_name TEXT NOT NULL,original_path TEXT NOT NULL,managed INTEGER NOT NULL,content_hash TEXT NOT NULL,format TEXT NOT NULL,bytes INTEGER NOT NULL,position INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,UNIQUE(row_id,column_id,content_hash));
CREATE INDEX IF NOT EXISTS document_assets_row ON document_assets(row_id,column_id,position);
CREATE INDEX IF NOT EXISTS document_assets_hash ON document_assets(content_hash);
CREATE TABLE IF NOT EXISTS document_texts(content_hash TEXT PRIMARY KEY,format TEXT NOT NULL,state TEXT NOT NULL,pages INTEGER,done_pages INTEGER NOT NULL DEFAULT 0,unread_pages INTEGER NOT NULL DEFAULT 0,markdown TEXT,engine TEXT,error TEXT,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS document_pages(content_hash TEXT NOT NULL,page INTEGER NOT NULL,kind TEXT NOT NULL,source TEXT NOT NULL,lines_json TEXT NOT NULL,PRIMARY KEY(content_hash,page));
-- Passages of each converted text, for literal search (FTS5, kept in step by
-- triggers) and search by meaning (one vector per passage and model).
CREATE TABLE IF NOT EXISTS document_chunks(id INTEGER PRIMARY KEY,content_hash TEXT NOT NULL,idx INTEGER NOT NULL,text TEXT NOT NULL,headings_json TEXT NOT NULL,page_from INTEGER,page_to INTEGER,label_from TEXT,label_to TEXT,marks_json TEXT NOT NULL DEFAULT '[]',UNIQUE(content_hash,idx));
CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(text,content='document_chunks',content_rowid='id',tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS document_chunks_insert AFTER INSERT ON document_chunks BEGIN INSERT INTO document_chunks_fts(rowid,text) VALUES(new.id,new.text); END;
CREATE TRIGGER IF NOT EXISTS document_chunks_delete AFTER DELETE ON document_chunks BEGIN INSERT INTO document_chunks_fts(document_chunks_fts,rowid,text) VALUES('delete',old.id,old.text); END;
CREATE TABLE IF NOT EXISTS chunk_embeddings(chunk_id INTEGER NOT NULL REFERENCES document_chunks(id) ON DELETE CASCADE,contract TEXT NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(chunk_id,contract));
CREATE TABLE IF NOT EXISTS db_relations(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,target_kind TEXT NOT NULL,target_id TEXT NOT NULL,target_vault_id TEXT,label TEXT,position INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS relations_row ON db_relations(row_id,column_id);
CREATE INDEX IF NOT EXISTS relations_target ON db_relations(target_id);
CREATE TABLE IF NOT EXISTS relation_details(a TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,b TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,page TEXT,figure TEXT,caption TEXT,note TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(a,b));
CREATE INDEX IF NOT EXISTS relation_details_b ON relation_details(b);
CREATE TABLE IF NOT EXISTS image_crops(pair TEXT PRIMARY KEY,placement TEXT);
CREATE TABLE IF NOT EXISTS image_origins(content_hash TEXT PRIMARY KEY,source_hash TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image_tags(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL REFERENCES image_assets(id) ON DELETE CASCADE,x REAL NOT NULL,y REAL NOT NULL,w REAL NOT NULL,h REAL NOT NULL,source TEXT NOT NULL DEFAULT 'manual',model TEXT,confidence REAL,state TEXT NOT NULL DEFAULT 'validated',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS image_tags_asset ON image_tags(asset_id);
CREATE TABLE IF NOT EXISTS image_tag_options(region_id TEXT NOT NULL REFERENCES image_tags(id) ON DELETE CASCADE,option_id TEXT NOT NULL,position INTEGER NOT NULL,PRIMARY KEY(region_id,option_id));
CREATE INDEX IF NOT EXISTS image_tag_options_option ON image_tag_options(option_id);
${visualTagReviewsSchema}
-- Suggestions of a vision model waiting for review (one set per image and
-- dictionary), so a queued analysis is ready when the researcher arrives.
CREATE TABLE IF NOT EXISTS image_tag_suggestions(asset_id TEXT NOT NULL REFERENCES image_assets(id) ON DELETE CASCADE,dictionary_id TEXT NOT NULL,image_version TEXT NOT NULL,choice_json TEXT NOT NULL,regions_json TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(asset_id,dictionary_id));
CREATE TABLE IF NOT EXISTS ai_prompts(hash TEXT PRIMARY KEY,text TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS search_documents(row_id TEXT PRIMARY KEY REFERENCES db_rows(id) ON DELETE CASCADE,database_id TEXT NOT NULL,body TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(row_id UNINDEXED,database_id UNINDEXED,body,tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS search_insert AFTER INSERT ON search_documents BEGIN INSERT INTO records_fts(rowid,row_id,database_id,body) VALUES(new.rowid,new.row_id,new.database_id,new.body); END;
CREATE TRIGGER IF NOT EXISTS search_delete AFTER DELETE ON search_documents BEGIN DELETE FROM records_fts WHERE rowid=old.rowid; END;
CREATE TRIGGER IF NOT EXISTS search_update AFTER UPDATE ON search_documents BEGIN DELETE FROM records_fts WHERE rowid=old.rowid; INSERT INTO records_fts(rowid,row_id,database_id,body) VALUES(new.rowid,new.row_id,new.database_id,new.body); END;
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,state TEXT NOT NULL,payload_json TEXT NOT NULL,done INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL,failed INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,message TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS job_errors(id INTEGER PRIMARY KEY,job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,item INTEGER NOT NULL,message TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS db_statistics(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,name TEXT NOT NULL,spec_json TEXT NOT NULL,position INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS statistics_database ON db_statistics(database_id,position);
CREATE TABLE IF NOT EXISTS db_views(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,name TEXT NOT NULL,view TEXT NOT NULL,criteria_json TEXT NOT NULL,position INTEGER NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS views_database ON db_views(database_id,position);
CREATE TABLE IF NOT EXISTS db_decisions(database_id TEXT PRIMARY KEY REFERENCES db_databases(id) ON DELETE CASCADE,markdown TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image_annotations(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL REFERENCES image_assets(id) ON DELETE CASCADE,row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,x REAL NOT NULL,y REAL NOT NULL,w REAL NOT NULL,h REAL NOT NULL,note TEXT NOT NULL DEFAULT '',tags_json TEXT NOT NULL DEFAULT '[]',color TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS annotations_asset ON image_annotations(asset_id);
CREATE INDEX IF NOT EXISTS annotations_row ON image_annotations(row_id);
CREATE TRIGGER IF NOT EXISTS annotations_follow_asset AFTER UPDATE OF row_id ON image_assets WHEN new.row_id IS NOT old.row_id BEGIN UPDATE image_annotations SET row_id=new.row_id WHERE asset_id=new.id; END;
CREATE TABLE IF NOT EXISTS restorations(id TEXT PRIMARY KEY,asset_id TEXT NOT NULL REFERENCES image_assets(id) ON DELETE CASCADE,row_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,task TEXT NOT NULL,prompt TEXT NOT NULL,region_json TEXT,file TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS restorations_asset ON restorations(asset_id,created_at);
CREATE TABLE IF NOT EXISTS tile_embeddings(content_hash TEXT NOT NULL,contract TEXT NOT NULL,tile INTEGER NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(content_hash,contract,tile));
CREATE TABLE IF NOT EXISTS image_fingerprints(content_hash TEXT PRIMARY KEY,hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image_pair_checks(pair TEXT PRIMARY KEY,same INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS variant_verdicts(pair TEXT PRIMARY KEY,a TEXT NOT NULL,b TEXT NOT NULL,verdict TEXT NOT NULL CHECK(verdict IN ('same','different')),kind TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image_appearances(id TEXT PRIMARY KEY,content_hash TEXT NOT NULL,work TEXT NOT NULL,author TEXT,year INTEGER,page TEXT,caption TEXT,note TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS image_appearances_hash ON image_appearances(content_hash);
CREATE TABLE IF NOT EXISTS image_miniatures(content_hash TEXT PRIMARY KEY,width INTEGER NOT NULL,height INTEGER NOT NULL,pixels BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS option_authorities(option_id TEXT PRIMARY KEY,column_id TEXT NOT NULL,link_json TEXT NOT NULL,linked_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS heritage_elements(option_id TEXT PRIMARY KEY,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,parent_option_id TEXT,group_key TEXT,type_key TEXT,latitude REAL,longitude REAL,coord_source TEXT,updated_at TEXT NOT NULL,osm_ref TEXT);
CREATE INDEX IF NOT EXISTS heritage_column ON heritage_elements(column_id);
CREATE TABLE IF NOT EXISTS heritage_link_batches(id TEXT PRIMARY KEY,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,applied INTEGER NOT NULL,snapshot_json TEXT NOT NULL,created_at TEXT NOT NULL,reverted_at TEXT);
CREATE TABLE IF NOT EXISTS heritage_proposals(id TEXT PRIMARY KEY,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,option_id TEXT NOT NULL,source TEXT NOT NULL,job_id TEXT,candidates_json TEXT NOT NULL,chosen INTEGER NOT NULL DEFAULT 0,accepted INTEGER NOT NULL DEFAULT 0,state TEXT NOT NULL DEFAULT 'pending',created_at TEXT NOT NULL,UNIQUE(column_id,option_id,source));
CREATE TABLE IF NOT EXISTS option_restores(id INTEGER PRIMARY KEY,batch_id TEXT NOT NULL,option_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS option_restores_batch ON option_restores(batch_id);
CREATE TABLE IF NOT EXISTS visual_maps(database_id TEXT PRIMARY KEY REFERENCES db_databases(id) ON DELETE CASCADE,key TEXT NOT NULL,created_at TEXT NOT NULL,data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS compare_boards(id TEXT PRIMARY KEY,name TEXT NOT NULL,asset_ids_json TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS then_now_compositions(id TEXT PRIMARY KEY,name TEXT NOT NULL,data_json TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS then_now_files(hash TEXT PRIMARY KEY,name TEXT NOT NULL,file TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,date TEXT,credit TEXT,page TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_folders(id TEXT PRIMARY KEY,parent_id TEXT REFERENCES chat_folders(id) ON DELETE CASCADE,name TEXT NOT NULL,color TEXT,icon TEXT,position INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_system_prompts(id TEXT PRIMARY KEY,name TEXT NOT NULL,instructions TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,folder_id TEXT REFERENCES chat_folders(id) ON DELETE SET NULL,database_ids_json TEXT NOT NULL,model_json TEXT,mode TEXT NOT NULL DEFAULT 'fast',pinned_at TEXT,archived INTEGER NOT NULL DEFAULT 0,messages_json TEXT NOT NULL DEFAULT '[]',message_count INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,view_ids_json TEXT NOT NULL DEFAULT '[]',system_prompt_id TEXT);
CREATE INDEX IF NOT EXISTS chat_conversations_updated ON chat_conversations(archived,updated_at);
CREATE TABLE IF NOT EXISTS embeddings(content_hash TEXT NOT NULL,contract TEXT NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(content_hash,contract));
CREATE TABLE IF NOT EXISTS record_embeddings(row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,contract TEXT NOT NULL,text_hash TEXT NOT NULL,vector BLOB NOT NULL,stale INTEGER NOT NULL DEFAULT 0,value_hash TEXT,PRIMARY KEY(row_id,contract));
CREATE TABLE IF NOT EXISTS image_captions(content_hash TEXT NOT NULL,contract TEXT NOT NULL,text TEXT NOT NULL,PRIMARY KEY(content_hash,contract));
CREATE TABLE IF NOT EXISTS page_documents(row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,format TEXT NOT NULL,source_markdown TEXT NOT NULL,imported_markdown TEXT,tree_json TEXT NOT NULL,PRIMARY KEY(row_id,column_id));
CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,column_id TEXT NOT NULL REFERENCES db_columns(id) ON DELETE CASCADE,before_value TEXT,value TEXT,model TEXT NOT NULL,revision TEXT NOT NULL,prompt TEXT NOT NULL,created_at TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending');
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY,batch_id TEXT NOT NULL,row_id TEXT NOT NULL,column_id TEXT NOT NULL,before_value TEXT,after_value TEXT,created_at TEXT NOT NULL,undone INTEGER NOT NULL DEFAULT 0,kind TEXT,undone_seq INTEGER,undo_mark INTEGER);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS saved_searches(id TEXT PRIMARY KEY,name TEXT NOT NULL,input_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agreement_experiments(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,name TEXT NOT NULL,created_at TEXT NOT NULL,total INTEGER NOT NULL,complete INTEGER NOT NULL,snapshot_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS agreement_database ON agreement_experiments(database_id,created_at);
CREATE TABLE IF NOT EXISTS automation_rules(id TEXT PRIMARY KEY,database_id TEXT NOT NULL REFERENCES db_databases(id) ON DELETE CASCADE,name TEXT NOT NULL,enabled INTEGER NOT NULL,config_json TEXT NOT NULL,last_scheduled INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS automation_control(id INTEGER PRIMARY KEY,muted INTEGER NOT NULL);
INSERT OR IGNORE INTO automation_control VALUES(1,0);
CREATE TABLE IF NOT EXISTS automation_events(id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),row_id TEXT NOT NULL REFERENCES db_rows(id) ON DELETE CASCADE,kind TEXT NOT NULL,column_id TEXT,rule_id TEXT REFERENCES automation_rules(id) ON DELETE CASCADE,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS automation_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,event_id TEXT NOT NULL,row_id TEXT NOT NULL,state TEXT NOT NULL,message TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(rule_id,event_id));
CREATE TRIGGER IF NOT EXISTS automation_row_created AFTER INSERT ON db_rows WHEN (SELECT muted FROM automation_control WHERE id=1)=0 AND EXISTS(SELECT 1 FROM automation_rules WHERE database_id=new.database_id AND enabled=1 AND json_extract(config_json,'$.trigger')='created') BEGIN INSERT INTO automation_events(row_id,kind,created_at) VALUES(new.id,'created',new.created_at); END;
CREATE TRIGGER IF NOT EXISTS automation_cell_inserted AFTER INSERT ON db_cells WHEN (SELECT muted FROM automation_control WHERE id=1)=0 AND EXISTS(SELECT 1 FROM automation_rules a JOIN db_rows r ON r.database_id=a.database_id WHERE r.id=new.row_id AND a.enabled=1 AND json_extract(a.config_json,'$.trigger')='changed') BEGIN INSERT INTO automation_events(row_id,column_id,kind,created_at) VALUES(new.row_id,new.column_id,'changed',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS automation_cell_updated AFTER UPDATE ON db_cells WHEN old.value_text IS NOT new.value_text AND (SELECT muted FROM automation_control WHERE id=1)=0 AND EXISTS(SELECT 1 FROM automation_rules a JOIN db_rows r ON r.database_id=a.database_id WHERE r.id=new.row_id AND a.enabled=1 AND json_extract(a.config_json,'$.trigger')='changed') BEGIN INSERT INTO automation_events(row_id,column_id,kind,created_at) VALUES(new.row_id,new.column_id,'changed',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS automation_cell_deleted AFTER DELETE ON db_cells WHEN (SELECT muted FROM automation_control WHERE id=1)=0 AND EXISTS(SELECT 1 FROM automation_rules a JOIN db_rows r ON r.database_id=a.database_id WHERE r.id=old.row_id AND a.enabled=1 AND json_extract(a.config_json,'$.trigger')='changed') BEGIN INSERT INTO automation_events(row_id,column_id,kind,created_at) VALUES(old.row_id,old.column_id,'changed',strftime('%Y-%m-%dT%H:%M:%fZ','now')); END;
CREATE TRIGGER IF NOT EXISTS automation_image_added AFTER INSERT ON image_assets WHEN (SELECT muted FROM automation_control WHERE id=1)=0 AND EXISTS(SELECT 1 FROM automation_rules a WHERE a.database_id=new.database_id AND a.enabled=1 AND json_extract(a.config_json,'$.trigger')='changed') BEGIN INSERT INTO automation_events(row_id,column_id,kind,created_at) VALUES(new.row_id,new.column_id,'changed',new.created_at); END;
`;
