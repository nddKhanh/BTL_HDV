package com.retail.order;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.context.Context;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.ws.rs.ServiceUnavailableException;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.eclipse.microprofile.faulttolerance.CircuitBreaker;
import org.eclipse.microprofile.faulttolerance.Retry;
import org.eclipse.microprofile.faulttolerance.Timeout;
import org.eclipse.microprofile.faulttolerance.exceptions.TimeoutException;
import org.jboss.logging.Logger;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.Map;

/**
 * Internal POST calls with one circuit breaker per dependency.
 * Only transport failures are retried; every target endpoint is idempotent per order.
 * HTTP error statuses pass through as {@link BadGatewayException} and never open a circuit.
 */
@ApplicationScoped
public class DownstreamClient {

    private static final Logger LOG = Logger.getLogger(DownstreamClient.class);

    @Inject ObjectMapper json;
    @Inject OpenTelemetry otel;
    @ConfigProperty(name = "app.internal-key") String key;

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

    @Timeout(value = 6, unit = ChronoUnit.SECONDS)
    @Retry(maxRetries = 2, delay = 200, jitter = 100, retryOn = DependencyUnavailableException.class)
    @CircuitBreaker(requestVolumeThreshold = 4, failureRatio = 0.5, delay = 10, delayUnit = ChronoUnit.SECONDS,
            failOn = {DependencyUnavailableException.class, TimeoutException.class})
    public Map<String, Object> catalog(String url, Object body) {
        return send(url, body);
    }

    @Timeout(value = 6, unit = ChronoUnit.SECONDS)
    @Retry(maxRetries = 2, delay = 200, jitter = 100, retryOn = DependencyUnavailableException.class)
    @CircuitBreaker(requestVolumeThreshold = 4, failureRatio = 0.5, delay = 10, delayUnit = ChronoUnit.SECONDS,
            failOn = {DependencyUnavailableException.class, TimeoutException.class})
    public Map<String, Object> payment(String url, Object body) {
        return send(url, body);
    }

    @Timeout(value = 6, unit = ChronoUnit.SECONDS)
    @Retry(maxRetries = 2, delay = 200, jitter = 100, retryOn = DependencyUnavailableException.class)
    @CircuitBreaker(requestVolumeThreshold = 4, failureRatio = 0.5, delay = 10, delayUnit = ChronoUnit.SECONDS,
            failOn = {DependencyUnavailableException.class, TimeoutException.class})
    public Map<String, Object> shipping(String url, Object body) {
        return send(url, body);
    }

    private Map<String, Object> send(String url, Object body) {
        HttpResponse<String> res;
        try {
            HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(5))
                    .header("Content-Type", "application/json")
                    .header("X-Internal-Key", key)
                    .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
            otel.getPropagators().getTextMapPropagator().inject(Context.current(), request, (r, k, v) -> r.header(k, v));
            res = http.send(request.build(), HttpResponse.BodyHandlers.ofString());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new DependencyUnavailableException("Dependency request interrupted");
        } catch (IOException e) {
            LOG.warnf("POST %s failed: %s", url, e);
            throw new DependencyUnavailableException("Dependency request failed");
        }
        if (res.statusCode() < 200 || res.statusCode() >= 300) {
            throw new BadGatewayException("Dependency request failed: " + url, res.statusCode());
        }
        try {
            return json.readValue(res.body(), new TypeReference<>() {});
        } catch (IOException e) {
            throw new BadGatewayException("Dependency returned invalid JSON: " + url, res.statusCode());
        }
    }

    /** The dependency could not be reached; safe to retry. */
    public static class DependencyUnavailableException extends ServiceUnavailableException {
        DependencyUnavailableException(String message) {
            super(message);
        }
    }
}
