const router = require("express").Router();
const Document = require("../models/Document");
const Employee = require("../models/Employee");
const Task = require("../models/Task");
const { authorize } = require("../middleware/authorize");

router.use(require("../middleware/auth"), require("../middleware/organizationScope"));

router.get("/", authorize("documents:read"), async (req, res, next) => {
  try {
    const documents = await Document.find({ organizationId: req.organizationId }).sort({ createdAt: -1 });
    res.json({ success: true, documents });
  } catch (error) { next(error); }
});

router.get("/:id/file", authorize("documents:read"), async (req, res, next) => {
  try {
    const doc = await Document.findOne({ _id: req.params.id, organizationId: req.organizationId })
      .select("+attachment");
    if (!doc?.attachment) return res.status(404).json({ message: "Attachment unavailable" });
    res.set("Cache-Control", "private, no-store").attachment(doc.attachmentName)
      .type("application/octet-stream").send(doc.attachment);
  } catch (error) { next(error); }
});

function validFile(name, buffer) {
  if (!name || name.length > 180 || /[\\/\x00-\x1f]/.test(name)) return false;
  const signatures = { pdf: "255044462d", png: "89504e470d0a1a0a", jpg: "ffd8ff", jpeg: "ffd8ff" };
  const ext = name.split(".").pop().toLowerCase();
  return Object.hasOwn(signatures, ext) && buffer.subarray(0,8).toString("hex").startsWith(signatures[ext]);
}

async function save(req, res, next) {
  try {
    const { organizationId } = req;
    const updates = {};
    for (const key of ["title","category","description","fileUrl","fileName","expiryDate","status","employeeId"]) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if (updates.employeeId && !(await Employee.exists({ _id: updates.employeeId, organizationId }))) {
      return res.status(400).json({ message: "Invalid employee" });
    }
    if (req.body.attachment) {
      const buffer = Buffer.from(req.body.attachment, "base64");
      if (buffer.length > 1024 * 1024 || !validFile(req.body.attachmentName, buffer)) {
        return res.status(400).json({ message: "Choose a PDF, JPG or PNG up to 1 MB" });
      }
      updates.attachment = buffer;
      updates.attachmentName = req.body.attachmentName;
      updates.uploadedBy = req.user.sub;
    } else if (req.body.removeAttachment === "yes") {
      updates.attachment = null;
      updates.attachmentName = null;
    }
    if (!Object.keys(updates).length) return res.status(400).json({ message: "Supply document details" });
    if (updates.expiryDate && updates.status === "active" &&
        new Date(updates.expiryDate).toISOString().slice(0,10) < new Date().toISOString().slice(0,10)) {
      updates.status = "expired";
    }
    const doc = req.params.id
      ? await Document.findOneAndUpdate({ _id: req.params.id, organizationId },
          { $set: updates }, { new: true, runValidators: true })
      : await Document.create({ ...updates, organizationId, uploadedBy: req.user.sub });
    if (!doc) return res.status(404).json({ message: "Document not found" });
    if (req.params.id && (updates.expiryDate !== undefined || updates.status === "pending")) {
      const filter = { organizationId, documentId: doc._id, status: { $ne: "completed" } };
      if (doc.status !== "pending" && doc.expiryDate) filter.dueDate = { $ne: doc.expiryDate };
      await Task.updateMany(filter, { $set: { status: "completed" } });
    }
    const document = doc.toObject();
    delete document.attachment;
    res.status(req.params.id ? 200 : 201).json({ success: true, document });
  } catch (error) { next(error); }
}

router.post("/", authorize("documents:create"), save);
router.put("/:id", authorize("documents:update"), save);
router.delete("/:id", authorize("documents:delete"), async (req, res, next) => {
  try {
    const { organizationId } = req;
    const document = await Document.findOneAndDelete({ _id: req.params.id, organizationId });
    if (!document) return res.status(404).json({ message: "Document not found" });
    await Task.updateMany({ organizationId, documentId: document._id }, { $set: { status: "completed" } });
    res.json({ success: true, message: "Document deleted" });
  } catch (error) { next(error); }
});

module.exports = router;
