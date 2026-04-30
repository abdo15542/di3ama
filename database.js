const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'di3ama.db');

let db;

async function initializeDatabase() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      city TEXT NOT NULL,
      verified INTEGER DEFAULT 0,
      id_doc TEXT,
      rating REAL DEFAULT 0,
      total_ratings INTEGER DEFAULT 0,
      wallet_balance REAL DEFAULT 0
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      description TEXT,
      daily_price REAL NOT NULL,
      deposit REAL NOT NULL,
      city TEXT NOT NULL,
      available INTEGER DEFAULT 1,
      image TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS rentals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL,
      renter_id INTEGER NOT NULL,
      owner_id INTEGER NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      total_price REAL NOT NULL,
      deposit_paid REAL NOT NULL,
      status TEXT DEFAULT 'pending_payment',
      delivery_photos TEXT,
      return_photos TEXT,
      late_days INTEGER DEFAULT 0,
      late_fee REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (item_id) REFERENCES items(id),
      FOREIGN KEY (renter_id) REFERENCES users(id),
      FOREIGN KEY (owner_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      message TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (rental_id) REFERENCES rentals(id),
      FOREIGN KEY (sender_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL,
      reviewer_id INTEGER NOT NULL,
      reviewed_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (rental_id) REFERENCES rentals(id),
      FOREIGN KEY (reviewer_id) REFERENCES users(id),
      FOREIGN KEY (reviewed_id) REFERENCES users(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS disputes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rental_id INTEGER NOT NULL,
      reported_by INTEGER NOT NULL,
      type TEXT NOT NULL,
      description TEXT,
      status TEXT DEFAULT 'open',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (rental_id) REFERENCES rentals(id)
    )
  `);

  saveDatabase();
  return db;
}

function saveDatabase() {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  }
}

// دوال التوافق مع واجهة better-sqlite3
function prepare(stmt) {
  return {
    get: (...params) => {
      const st = db.prepare(stmt);
      st.bind(params);
      if (st.step()) {
        const cols = st.getColumnNames();
        const vals = st.get();
        st.free();
        const obj = {};
        cols.forEach((c, i) => obj[c] = vals[i]);
        return obj;
      } else {
        st.free();
        return undefined;
      }
    },
    all: (...params) => {
      const st = db.prepare(stmt);
      st.bind(params);
      const rows = [];
      while (st.step()) {
        const cols = st.getColumnNames();
        const vals = st.get();
        const obj = {};
        cols.forEach((c, i) => obj[c] = vals[i]);
        rows.push(obj);
      }
      st.free();
      return rows;
    },
    run: (...params) => {
      db.run(stmt, params);
      saveDatabase();
      const lastId = getLastInsertId();
      return { lastInsertRowid: lastId, changes: db.getRowsModified() };
    }
  };
}

function getLastInsertId() {
  const res = db.exec('SELECT last_insert_rowid() as id');
  if (res.length && res[0].values.length) return res[0].values[0][0];
  return null;
}

module.exports = {
  initializeDatabase,
  saveDatabase,
  prepare,
  getLastInsertId
};