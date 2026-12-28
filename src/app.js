const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const mongoose = require('mongoose');
const config = require('./config');
const ApiError = require('./utils/ApiError');

const app = express();

app.set('trust proxy', 1);
app.use(
  cors({
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
  })
);
app.use(express.json({ limit: '200kb' }));
if (config.env !== 'test') app.use(morgan('tiny'));

app.get('/api/health', async (req, res) => {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  let adminExists = null;
  try {
    // eslint-disable-next-line global-require
    const Agent = require('./models/Agent');
    adminExists = Boolean(await Agent.exists({ role: 'admin' }));
  } catch (e) {
    adminExists = null;
  }
  /* host بس (من غير يوزر أو باسورد) عشان نعرف متصلين بـAtlas ولا in-memory */
  const host = (mongoose.connection.host || '').replace(/^.*@/, '');
  res.json({
    ok: mongoose.connection.readyState === 1,
    db: states[mongoose.connection.readyState] || 'unknown',
    dbHost: host || null,
    dbName: mongoose.connection.name || null,
    uptime: Math.round(process.uptime()),
    time: new Date().toISOString(),
    adminExists,
  });
});

app.use('/api/auth', require('./routes/auth'));
app.use('/api', require('./routes/public'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/agent', require('./routes/agent'));

app.use((req, res, next) => next(ApiError.notFound('NOT_FOUND', 'المسار غير موجود')));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.name === 'ValidationError' ? 400 : 500);
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({
    error: {
      code: err.code || (err.name === 'ValidationError' ? 'VALIDATION' : 'INTERNAL'),
      message: err.message || 'حصل خطأ غير متوقع',
      details: err.details || (err.errors ? Object.keys(err.errors) : undefined),
    },
  });
});

module.exports = app;
