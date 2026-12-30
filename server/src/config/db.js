import mongoose from 'mongoose';

export function buildMongoConnectOptions(uri) {
  let hasExplicitDb = false;
  try {
    const pathname = new URL(uri).pathname;
    hasExplicitDb = pathname.length > 1;
  } catch {
    hasExplicitDb = false;
  }

  return {
    serverSelectionTimeoutMS: 5000,
    ...(hasExplicitDb ? {} : { dbName: 'syncdoc' }),
  };
}

export async function connectDB(
  uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/syncdoc'
) {
  const conn = await mongoose.connect(uri, buildMongoConnectOptions(uri));
  console.log(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
  return conn;
}
