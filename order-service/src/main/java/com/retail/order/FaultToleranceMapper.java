package com.retail.order;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.ExceptionMapper;
import jakarta.ws.rs.ext.Provider;
import org.eclipse.microprofile.faulttolerance.exceptions.FaultToleranceException;
import java.util.Map;

/** An open circuit or a timed-out dependency is reported as 503, not as a server error. */
@Provider
public class FaultToleranceMapper implements ExceptionMapper<FaultToleranceException> {
    @Override
    public Response toResponse(FaultToleranceException e) {
        return Response.status(503).type(MediaType.APPLICATION_JSON)
                .entity(Map.of("error", Map.of("code", "DEPENDENCY_UNAVAILABLE",
                        "message", "A downstream service is temporarily unavailable")))
                .build();
    }
}
