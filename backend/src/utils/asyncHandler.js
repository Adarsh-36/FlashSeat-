/**
 * Wraps an async Express route handler or middleware and forwards any thrown/rejected error
 * to next(error) so the centralized error-handling middleware processes all failures consistently.
 */
const asyncHandler = (requestHandler) => async (req, res, next) => {
    try {
        await requestHandler(req, res, next);
    } catch (error) {
        next(error);
    }
};

export { asyncHandler };
