package com.retail.catalog.security;

import io.quarkus.security.identity.SecurityIdentity;
import jakarta.annotation.Priority;
import jakarta.inject.Inject;
import jakarta.ws.rs.Priorities;
import jakarta.ws.rs.container.ContainerRequestContext;
import jakarta.ws.rs.container.ContainerRequestFilter;
import jakarta.ws.rs.container.PreMatching;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.Provider;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * /api/admin/** requires a Keycloak token with the admin role or X-Admin-Key; /internal/** requires X-Internal-Key.
 * Runs pre-matching so unknown protected paths are also rejected before routing.
 */
@Provider
@PreMatching
@Priority(Priorities.AUTHENTICATION)
public class ApiKeyFilter implements ContainerRequestFilter {

    public static final String ADMIN_HEADER = "X-Admin-Key";
    public static final String INTERNAL_HEADER = "X-Internal-Key";

    @Inject
    ApiKeys apiKeys;

    @Inject
    SecurityIdentity identity;

    @Override
    public void filter(ContainerRequestContext request) {
        String path = normalize(request.getUriInfo().getPath());
        if (isUnder(path, "api/admin")) {
            if (!identity.hasRole("admin") && !apiKeys.isValidAdminKey(request.getHeaderString(ADMIN_HEADER))) {
                reject(request, identity.isAnonymous() ? Response.Status.UNAUTHORIZED : Response.Status.FORBIDDEN);
            }
        } else if (isUnder(path, "internal")) {
            if (!apiKeys.isValidInternalKey(request.getHeaderString(INTERNAL_HEADER))) {
                reject(request, Response.Status.UNAUTHORIZED);
            }
        }
    }

    private static String normalize(String path) {
        String p = path == null ? "" : path;
        while (p.startsWith("/")) p = p.substring(1);
        return p;
    }

    private static boolean isUnder(String path, String prefix) {
        return path.equals(prefix) || path.startsWith(prefix + "/");
    }

    private static void reject(ContainerRequestContext request, Response.Status status) {
        Object requestId = request.getProperty(RequestIdFilter.REQUEST_ID_PROP);
        Map<String, Object> error = new LinkedHashMap<>();
        error.put("code", status == Response.Status.FORBIDDEN ? "FORBIDDEN" : "UNAUTHORIZED");
        error.put("message", status == Response.Status.FORBIDDEN ? "Admin role required" : "Missing or invalid credentials");
        error.put("requestId", requestId == null ? "unknown" : requestId.toString());
        request.abortWith(Response.status(status)
                .type(MediaType.APPLICATION_JSON)
                .entity(Map.of("error", error))
                .build());
    }
}
