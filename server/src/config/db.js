import mongoose from 'mongoose';

export async function connectDB(uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/syncdoc') {
  const conn = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 5000,
  });
  console.log(`MongoDB connected: ${conn.connection.host}`);
  return conn;
}
