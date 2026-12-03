const mongoose = require('mongoose');

/**
 * Connect to MongoDB using MONGODB_URI or local default.
 */
async function connectDB(uri) {
  const mongoUri = uri || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/joblink';
  await mongoose.connect(mongoUri);
  return mongoose.connection;
}

module.exports = { connectDB };
