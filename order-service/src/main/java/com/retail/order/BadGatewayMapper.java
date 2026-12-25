package com.retail.order;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.ExceptionMapper;
import jakarta.ws.rs.ext.Provider;
import java.util.Map;

/** Business rejections from a dependency reach the client as 409/422; other failures stay 503. */
@Provider
public class BadGatewayMapper implements ExceptionMapper<BadGatewayException> {
    @Override
    public Response toResponse(BadGatewayException e) {
        int status = e.upstreamStatus;
        if (status == 409 && e.getMessage().contains("/internal/stock/")) {
            return error(409, "INSUFFICIENT_STOCK", "Not enough stock for one or more items");
        }
        if (status == 409) return error(409, "CONFLICT", "The request conflicts with the current state");
        if (status == 400 || status == 404 || status == 422) return error(422, "INVALID_ITEMS", "One or more items are unavailable or invalid");
        return error(503, "DEPENDENCY_ERROR", "A downstream service failed");
    }

    private static Response error(int status, String code, String message) {
        return Response.status(status).type(MediaType.APPLICATION_JSON)
                .entity(Map.of("error", Map.of("code", code, "message", message))).build();
    }
}
