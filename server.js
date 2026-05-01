const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const dbModule = require('./database');

const app = express();

// تشغيل الخادم بعد تهيئة قاعدة البيانات
async function start() {
  await dbModule.initializeDatabase();

  app.set('view engine', 'ejs');

  // منع التخزين المؤقت للملفات الثابتة
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
    next();
  });

  app.use(express.static('public'));
  app.use('/uploads', express.static('uploads'));
  app.use(bodyParser.urlencoded({ extended: true }));
  app.use(session({
    secret: 'di3ama_secret_key_2024',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 86400000 }
  }));

  if (!fs.existsSync('uploads')) fs.mkdirSync('uploads');
  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, 'uploads'),
    filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
  });
  const upload = multer({ storage });

  function updateLateFees() {
    const now = new Date().toISOString().split('T')[0];
    dbModule.prepare(`
      UPDATE rentals SET
        late_days = MAX(0, CAST(julianday(?) - julianday(end_date) AS INTEGER)),
        late_fee = MAX(0, CAST(julianday(?) - julianday(end_date) AS INTEGER)) *
                   (total_price * 1.0 / MAX(1, CAST(julianday(end_date) - julianday(start_date) AS INTEGER) + 1)) * 0.5
      WHERE status IN ('confirmed','delivered') AND end_date < ?
    `).run(now, now, now);

    const expired = dbModule.prepare("SELECT * FROM rentals WHERE status = 'delivered' AND late_days >= 7").all();
    expired.forEach(r => {
      dbModule.prepare("UPDATE rentals SET status = 'completed', late_fee = deposit_paid WHERE id = ?").run(r.id);
      dbModule.prepare("UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?").run(r.total_price, r.owner_id);
      dbModule.prepare("UPDATE items SET available = 1 WHERE id = ?").run(r.item_id);
    });
  }

  function requireLogin(req, res, next) {
    if (!req.session.user) return res.redirect('/login');
    next();
  }

  app.get('/', (req, res) => {
    updateLateFees();
    const { city, category } = req.query;
    let query = `SELECT items.*, users.name AS owner_name, users.rating FROM items JOIN users ON items.owner_id = users.id WHERE items.available = 1`;
    const params = [];
    if (city) { query += ' AND items.city = ?'; params.push(city); }
    if (category) { query += ' AND items.category = ?'; params.push(category); }
    query += ' ORDER BY items.created_at DESC LIMIT 20';
    const items = dbModule.prepare(query).all(...params);
    res.render('index', { items, user: req.session.user || null, city: city || '', category: category || '' });
  });

  app.get('/login', (req, res) => res.render('login', { error: null }));
  app.post('/login', (req, res) => {
    const { phone } = req.body;
    const user = dbModule.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
    if (user) {
      req.session.user = user;
      res.redirect('/dashboard');
    } else {
      res.render('login', { error: 'رقم الهاتف غير مسجل' });
    }
  });

  app.get('/register', (req, res) => res.render('register', { error: null }));
  app.post('/register', upload.single('id_doc'), (req, res) => {
    const { name, phone, city } = req.body;
    try {
      dbModule.prepare('INSERT INTO users (name, phone, city, id_doc) VALUES (?, ?, ?, ?)').run(name, phone, city, req.file ? req.file.filename : null);
      const user = dbModule.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
      req.session.user = user;
      res.redirect('/dashboard');
    } catch (e) {
      res.render('register', { error: 'رقم الهاتف موجود مسبقاً' });
    }
  });

  app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
  });

  app.get('/dashboard', requireLogin, (req, res) => {
    const user = dbModule.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id);
    req.session.user = user;
    updateLateFees();
    const myItems = dbModule.prepare('SELECT * FROM items WHERE owner_id = ?').all(user.id);
    const myRentals = dbModule.prepare(`
      SELECT r.*, i.title AS item_title FROM rentals r
      JOIN items i ON r.item_id = i.id
      WHERE r.renter_id = ? ORDER BY r.created_at DESC
    `).all(user.id);
    const incomingRentals = dbModule.prepare(`
      SELECT r.*, i.title AS item_title, u.name AS renter_name
      FROM rentals r JOIN items i ON r.item_id = i.id
      JOIN users u ON r.renter_id = u.id
      WHERE r.owner_id = ? ORDER BY r.created_at DESC
    `).all(user.id);
    const reviewsGiven = dbModule.prepare('SELECT rental_id FROM reviews WHERE reviewer_id = ?').all(user.id).map(r => r.rental_id);
    res.render('dashboard', { user, myItems, myRentals, incomingRentals, reviewsGiven });
  });

  app.get('/add-item', requireLogin, (req, res) => res.render('add-item', { user: req.session.user }));
  app.post('/add-item', requireLogin, upload.single('image'), (req, res) => {
    const { title, category, description, daily_price, deposit, city } = req.body;
    dbModule.prepare(`INSERT INTO items (owner_id, title, category, description, daily_price, deposit, city, image) VALUES (?,?,?,?,?,?,?,?)`)
      .run(req.session.user.id, title, category, description, daily_price, deposit, city, req.file ? req.file.filename : null);
    res.redirect('/dashboard');
  });

  app.get('/item/:id', (req, res) => {
    const item = dbModule.prepare('SELECT items.*, users.name AS owner_name, users.rating FROM items JOIN users ON items.owner_id = users.id WHERE items.id = ?').get(req.params.id);
    if (!item) return res.send('المادة غير موجودة');
    res.render('item', { item, user: req.session.user || null });
  });

  app.post('/rent/:id', requireLogin, (req, res) => {
    const item = dbModule.prepare('SELECT * FROM items WHERE id = ? AND available = 1').get(req.params.id);
    if (!item) return res.send('المادة غير متاحة');
    const { start_date, days } = req.body;
    const endDate = new Date(start_date);
    endDate.setDate(endDate.getDate() + parseInt(days));
    const totalPrice = item.daily_price * parseInt(days);
    dbModule.prepare("INSERT INTO rentals (item_id, renter_id, owner_id, start_date, end_date, total_price, deposit_paid, status) VALUES (?,?,?,?,?,?,?,'pending_payment')")
      .run(item.id, req.session.user.id, item.owner_id, start_date, endDate.toISOString().split('T')[0], totalPrice, item.deposit);
    const rentalId = dbModule.prepare('SELECT last_insert_rowid() as id FROM rentals').get().id;
    res.redirect(`/payment/${rentalId}`);
  });

  app.get('/payment/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT r.*, i.title FROM rentals r JOIN items i ON r.item_id = i.id WHERE r.id = ? AND r.renter_id = ?').get(req.params.rental_id, req.session.user.id);
    if (!rental) return res.send('غير موجود');
    res.render('payment', { rental, user: req.session.user });
  });

  app.post('/pay/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND renter_id = ? AND status = ?').get(req.params.rental_id, req.session.user.id, 'pending_payment');
    if (!rental) return res.send('عملية غير صالحة');
    const total = rental.total_price + rental.deposit_paid;
    const user = dbModule.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id);
    if (user.wallet_balance < total) return res.send('رصيد غير كافٍ. <a href="/add-balance/1000">اشحن 1000 د.ل</a>');
    dbModule.prepare('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ?').run(total, user.id);
    dbModule.prepare('UPDATE rentals SET status = ? WHERE id = ?').run('confirmed', rental.id);
    dbModule.prepare('UPDATE items SET available = 0 WHERE id = ?').run(rental.item_id);
    res.redirect('/payment-success');
  });

  app.get('/payment-success', (req, res) => res.render('payment-success'));

  app.post('/confirm-delivery/:rental_id', requireLogin, upload.array('photos', 5), (req, res) => {
    const rental = dbModule.prepare("SELECT * FROM rentals WHERE id = ? AND owner_id = ? AND status = 'confirmed'").get(req.params.rental_id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    const photos = req.files.map(f => f.filename);
    dbModule.prepare('UPDATE rentals SET delivery_photos = ?, status = ? WHERE id = ?').run(JSON.stringify(photos), 'delivered', rental.id);
    res.redirect('/dashboard');
  });

  app.post('/confirm-return/:rental_id', requireLogin, upload.array('photos', 5), (req, res) => {
    const rental = dbModule.prepare("SELECT * FROM rentals WHERE id = ? AND owner_id = ? AND status = 'delivered'").get(req.params.rental_id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    const photos = req.files.map(f => f.filename);
    const finalDeposit = Math.max(0, rental.deposit_paid - rental.late_fee);
    if (finalDeposit > 0) dbModule.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(finalDeposit, rental.renter_id);
    dbModule.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(rental.total_price, rental.owner_id);
    dbModule.prepare('UPDATE rentals SET return_photos = ?, status = ?, late_fee = ? WHERE id = ?').run(JSON.stringify(photos), 'completed', rental.late_fee, rental.id);
    dbModule.prepare('UPDATE items SET available = 1 WHERE id = ?').run(rental.item_id);
    res.redirect('/dashboard');
  });

  app.get('/messages/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    const messages = dbModule.prepare('SELECT m.*, u.name FROM messages m JOIN users u ON m.sender_id = u.id WHERE rental_id = ? ORDER BY m.created_at ASC').all(rental.id);
    res.render('messages', { rental, messages, user: req.session.user });
  });

  app.post('/messages/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    dbModule.prepare('INSERT INTO messages (rental_id, sender_id, message) VALUES (?,?,?)').run(rental.id, req.session.user.id, req.body.message);
    res.redirect(`/messages/${rental.id}`);
  });

  app.get('/dispute/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    res.render('dispute', { rental, user: req.session.user });
  });

  app.post('/dispute/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    dbModule.prepare('INSERT INTO disputes (rental_id, reported_by, type, description) VALUES (?,?,?,?)').run(rental.id, req.session.user.id, req.body.type, req.body.description);
    dbModule.prepare("UPDATE rentals SET status = 'disputed' WHERE id = ?").run(rental.id);
    res.redirect('/dashboard');
  });

  app.get('/review/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    const exists = dbModule.prepare('SELECT id FROM reviews WHERE rental_id = ? AND reviewer_id = ?').get(rental.id, req.session.user.id);
    if (exists) return res.send('قمت بالتقييم مسبقاً');
    const reviewedUser = rental.renter_id === req.session.user.id
      ? dbModule.prepare('SELECT id, name FROM users WHERE id = ?').get(rental.owner_id)
      : dbModule.prepare('SELECT id, name FROM users WHERE id = ?').get(rental.renter_id);
    res.render('review', { rental, reviewedUser, user: req.session.user });
  });

  app.post('/review/:rental_id', requireLogin, (req, res) => {
    const rental = dbModule.prepare('SELECT * FROM rentals WHERE id = ? AND (renter_id = ? OR owner_id = ?)').get(req.params.rental_id, req.session.user.id, req.session.user.id);
    if (!rental) return res.send('غير مصرح');
    const reviewedId = rental.renter_id === req.session.user.id ? rental.owner_id : rental.renter_id;
    dbModule.prepare('INSERT INTO reviews (rental_id, reviewer_id, reviewed_id, rating, comment) VALUES (?,?,?,?,?)').run(rental.id, req.session.user.id, reviewedId, req.body.rating, req.body.comment);
    const avg = dbModule.prepare('SELECT AVG(rating) as avg, COUNT(*) as cnt FROM reviews WHERE reviewed_id = ?').get(reviewedId);
    dbModule.prepare('UPDATE users SET rating = ?, total_ratings = ? WHERE id = ?').run(avg.avg, avg.cnt, reviewedId);
    res.redirect('/dashboard');
  });

  app.get('/add-balance/:amount', requireLogin, (req, res) => {
    dbModule.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(Number(req.params.amount), req.session.user.id);
    res.redirect('/dashboard');
  });

  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`🏗️ دعامة تعمل على المنفذ ${PORT}`));
}

start().catch(err => {
  console.error('فشل بدء الخادم', err);
  process.exit(1);
});