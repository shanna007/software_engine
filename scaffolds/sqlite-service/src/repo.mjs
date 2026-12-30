/** node:sqlite 内存数据访问层。 */
import {DatabaseSync} from 'node:sqlite';
export function openRepo(location = ':memory:') {
  const db = new DatabaseSync(location);
  db.exec('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE)');
  return db;
}
export function addItem(db, name) {
  const result = db.prepare('INSERT INTO items (name) VALUES (?)').run(name);
  return {id: Number(result.lastInsertRowid), name};
}
export function listItems(db) {
  return db.prepare('SELECT id, name FROM items ORDER BY id').all().map(row => ({id: Number(row.id), name: String(row.name)}));
}
