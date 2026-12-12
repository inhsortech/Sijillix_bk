function errorHandler(error, req, res, next) {
  if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
    return res.status(error.status).json({ message: "Invalid request body or size" });
  }

  if (error.code === 11000) {
    return res.status(409).json({
      message: "A record with these details already exists",
    });
  }

  if (error.name === "ValidationError") {
    return res.status(400).json({
      message: error.message,
    });
  }

  if (error.name === "CastError") {
    return res.status(400).json({
      message: "Invalid ID",
    });
  }

  console.error("Request failed", req.method, req.path, error.name);
  res.status(500).json({
    message: "Internal server error",
  });
}

module.exports = errorHandler;
