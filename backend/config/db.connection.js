const mongoose = require("mongoose");

// Treat request values as data: {"$ne": null} in a body must not become a query operator.
mongoose.set("sanitizeFilter", true);

const connectDB = async () => {
    const conn = await mongoose.connect(process.env.MONGO_URL, { serverSelectionTimeoutMS: 10000 });
    console.log(`MongoDB connected: ${conn.connection.host}`);
};

module.exports = connectDB;
