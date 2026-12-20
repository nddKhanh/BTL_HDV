package com.retail.gateway;

import io.smallrye.faulttolerance.api.Guard;
import jakarta.enterprise.context.ApplicationScoped;
import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Sends requests to upstream services through one circuit breaker per service.
 * Only connection errors and timeouts count as failures; HTTP error statuses are passed through.
 */
@ApplicationScoped
public class UpstreamClient {

    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(2))
            .build();
    private final Map<String, Guard> guards = new ConcurrentHashMap<>();

    public HttpResponse<byte[]> send(String service, HttpRequest request) throws Exception {
        return guards.computeIfAbsent(service, UpstreamClient::newGuard)
                .call(() -> http.send(request, HttpResponse.BodyHandlers.ofByteArray()), HttpResponse.class);
    }

    private static Guard newGuard(String service) {
        return Guard.create()
                .withDescription(service)
                .withCircuitBreaker()
                    .requestVolumeThreshold(4)
                    .failureRatio(0.5)
                    .delay(10, ChronoUnit.SECONDS)
                    .failOn(IOException.class)
                    .done()
                .build();
    }
}
