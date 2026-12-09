/**
 * Error carrying an HTTP status, thrown by the admin data layer and turned
 * into a JSON response by the admin router's error handler.
 */
class ApiError extends Error {
    constructor(status, message, details = undefined) {
        super(message);
        this.status = status;
        this.details = details;
    }
}

module.exports = { ApiError };
