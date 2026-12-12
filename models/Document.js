const mongoose = require("mongoose");

const documentSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      index: true,
    },

    title: {
      type: String,
      trim: true,
      required: true,
    },

    category: String,
    description: String,
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: "Employee", default: null },
    attachment: { type: Buffer, select: false },
    attachmentName: String,
    fileUrl: String,
    fileName: String,

    uploadedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },

    expiryDate: Date,

    status: {
      type: String,
      enum: ["active", "expired", "pending"],
      default: "active",
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model("Document", documentSchema);
