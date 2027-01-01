// not found
const notFound = (req, res, next) => {
    const error = new Error(`Not Found : ${req.originalUrl}`);
    res.status(404);
    next(error);
};

// ERROR handler
// 2.2.7 build 80:
// - a malformed id (Mongoose CastError) or a failed schema check is the caller's
//   mistake: answer 400, not 500
// - never send the stack trace to the app (it shows file paths and code); it is
//   still written to the server log
const errorHandler = (err, req, res, next) => {
    let statuscode = res.statusCode == 200 ? 500 : res.statusCode;
    let message = err?.message;
    if (err?.name === "CastError") {
        statuscode = 400;
        message = `Invalid ${err.path || "id"}`;
    } else if (err?.name === "ValidationError") {
        statuscode = 400;
    } else if (err?.type === "entity.too.large") {
        statuscode = 413;
        message = "Request is too large";
    }
    if (statuscode >= 500) {
        console.error("[errorHandler]", req.method, req.originalUrl, err);
    }
    res.status(statuscode);
    res.json({ success: false, message });
};

module.exports = {
errorHandler,
notFound
};
