package com.retail.gateway;

import io.opentelemetry.api.OpenTelemetry;
import io.smallrye.common.annotation.Blocking;
import io.vertx.core.http.HttpServerRequest;
import jakarta.inject.Inject;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriInfo;
import org.eclipse.microprofile.faulttolerance.exceptions.CircuitBreakerOpenException;
import org.jboss.logging.Logger;
import java.net.URI;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Single public entry point: routing, rate limiting, request tracing and failure isolation. */
@Path("/{path:.*}")
@Blocking
public class GatewayResource {

    private static final Logger LOG = Logger.getLogger(GatewayResource.class);
    private static final String REQUEST_ID = "X-Request-Id";
    private static final List<String> FORWARDED =
            List.of("Content-Type", "Accept", "Authorization", "X-Admin-Key", "X-Checkout-Key");

    @Inject RouteTable routes;
    @Inject RateLimiter limiter;
    @Inject UpstreamClient upstream;
    @Inject OpenTelemetry otel;
    @Context UriInfo uri;
    @Context HttpHeaders headers;
    @Context HttpServerRequest server;

    @GET public Response get() { return forward("GET", null); }
    @POST public Response post(byte[] body) { return forward("POST", body); }
    @PUT public Response put(byte[] body) { return forward("PUT", body); }
    @PATCH public Response patch(byte[] body) { return forward("PATCH", body); }
    @DELETE public Response delete() { return forward("DELETE", null); }

    private Response forward(String method, byte[] body) {
        String requestId = requestId();
        URI target = uri.getRequestUri();
        String path = target.getRawPath();
        if (!limiter.allow(server.remoteAddress().hostAddress())) {
            return error(429, "RATE_LIMITED", "Too many requests", requestId);
        }
        // Encoded or dot segments could resolve to a different path upstream.
        if (path.contains("..") || path.contains("%") || path.contains("//")) {
            return error(404, "ROUTE_NOT_FOUND", "No public route for this path", requestId);
        }
        RouteTable.Route route = routes.match(path).orElse(null);
        if (route == null) {
            return error(404, "ROUTE_NOT_FOUND", "No public route for this path", requestId);
        }

        String query = target.getRawQuery();
        HttpRequest.Builder request = HttpRequest
                .newBuilder(URI.create(route.baseUrl() + path + (query == null ? "" : "?" + query)))
                .timeout(Duration.ofSeconds(60))
                .header(REQUEST_ID, requestId)
                .method(method, body == null || body.length == 0
                        ? HttpRequest.BodyPublishers.noBody()
                        : HttpRequest.BodyPublishers.ofByteArray(body));
        for (String name : FORWARDED) {
            String value = headers.getHeaderString(name);
            if (value != null) request.header(name, value);
        }
        otel.getPropagators().getTextMapPropagator().inject(io.opentelemetry.context.Context.current(), request, (r, k, v) -> r.header(k, v));

        long start = System.nanoTime();
        try {
            HttpResponse<byte[]> result = upstream.send(route.service(), request.build());
            LOG.infof("%s %s -> %s %d (%d ms) requestId=%s", method, path, route.service(),
                    result.statusCode(), (System.nanoTime() - start) / 1_000_000, requestId);
            Response.ResponseBuilder out = Response.status(result.statusCode()).header(REQUEST_ID, requestId);
            result.headers().firstValue("Content-Type").ifPresent(t -> out.header("Content-Type", t));
            result.headers().firstValue("Location").ifPresent(l -> out.header("Location", l));
            return result.body().length == 0 ? out.build() : out.entity(result.body()).build();
        } catch (CircuitBreakerOpenException e) {
            LOG.warnf("%s %s -> %s circuit open requestId=%s", method, path, route.service(), requestId);
            return error(503, "CIRCUIT_OPEN", route.service() + " is temporarily unavailable", requestId);
        } catch (Exception e) {
            if (e instanceof InterruptedException) Thread.currentThread().interrupt();
            LOG.warnf("%s %s -> %s failed: %s requestId=%s", method, path, route.service(), e, requestId);
            return error(503, "UPSTREAM_UNAVAILABLE", route.service() + " did not respond", requestId);
        }
    }

    private String requestId() {
        String given = headers.getHeaderString(REQUEST_ID);
        return given != null && given.matches("[A-Za-z0-9._-]{1,80}") ? given : UUID.randomUUID().toString();
    }

    private static Response error(int status, String code, String message, String requestId) {
        return Response.status(status).type(MediaType.APPLICATION_JSON).header(REQUEST_ID, requestId)
                .entity(Map.of("error", Map.of("code", code, "message", message, "requestId", requestId)))
                .build();
    }
}
