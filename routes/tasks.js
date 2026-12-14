const router = require("express").Router();
const Task = require("../models/Task");
const User = require("../models/User");
const { authorize } = require("../middleware/authorize");
router.use(require("../middleware/auth"), require("../middleware/organizationScope"));

function assignee(organizationId) {
  return { path: "assignedTo", select: "name", match: { organizationId, active: true } };
}

router.get("/", authorize("tasks:read"), async (req, res, next) => {
  try {
    const { organizationId } = req;
    const tasks = await Task.find({ organizationId }).sort({ createdAt: -1 })
      .populate(assignee(organizationId))
      .populate({ path: "createdBy", select: "name", match: { organizationId } });
    res.json({ success: true, tasks });
  } catch (error) { next(error); }
});

router.get("/assignees", authorize("tasks:update"), async (req, res, next) => {
  try {
    const users = await User.find({ organizationId: req.organizationId, active: true })
      .select("name").sort({ name: 1 });
    res.json({ success: true, users });
  } catch (error) { next(error); }
});

async function save(req, res, next) {
  try {
    const { organizationId } = req;
    const values = {};
    for (const key of ["title", "description", "dueDate", "priority", "status", "assignedTo"]) {
      if (req.body[key] !== undefined) values[key] = req.body[key];
    }
    if (!Object.keys(values).length) return res.status(400).json({ message: "Supply task details" });
    if (values.assignedTo && !(await User.exists({ _id: values.assignedTo, organizationId, active: true }))) {
      return res.status(400).json({ message: "Invalid task assignee" });
    }
    const previous = req.params.id && values.assignedTo
      ? await Task.findOne({ _id: req.params.id, organizationId }).select("assignedTo")
      : null;
    const task = req.params.id
      ? await Task.findOneAndUpdate({ _id: req.params.id, organizationId },
          { $set: values }, { new: true, runValidators: true })
      : await Task.create({ ...values, organizationId, createdBy: req.user.sub });
    if (!task) return res.status(404).json({ message: "Task not found" });
    if (values.assignedTo && String(previous?.assignedTo) !== String(task.assignedTo)) {
      await require("../config/activityMail").activity("task", task, [task.assignedTo]);
    }
    await task.populate(assignee(organizationId));
    res.status(req.params.id ? 200 : 201).json({ success: true, task });
  } catch (error) { next(error); }
}

router.post("/", authorize("tasks:create"), save);
router.patch("/:id", authorize("tasks:update"), save);
router.delete("/:id", authorize("tasks:delete"), async (req, res, next) => {
  try {
    const task = await Task.findOneAndDelete({ _id: req.params.id, organizationId: req.organizationId });
    if (!task) return res.status(404).json({ message: "Task not found" });
    res.json({ success: true });
  } catch (error) { next(error); }
});

module.exports = router;
