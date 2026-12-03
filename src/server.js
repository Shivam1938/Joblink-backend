require('dotenv').config();

const { connectDB } = require('./config/db');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 5000;

async function start() {
  try {
    await connectDB();
    console.log('Connected to MongoDB');

    const app = createApp();
    app.listen(PORT, () => {
      console.log(`JobLink backend listening on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start JobLink backend:', err.message);
    process.exit(1);
  }
}

start();
