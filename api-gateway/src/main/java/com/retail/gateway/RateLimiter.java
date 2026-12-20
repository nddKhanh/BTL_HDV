package com.retail.gateway;

import jakarta.enterprise.context.ApplicationScoped;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import java.util.HashMap;
import java.util.Map;

/** Fixed one-minute window per client address, kept in memory of a single gateway instance. */
@ApplicationScoped
public class RateLimiter {

    @ConfigProperty(name = "app.rate-limit-per-minute")
    int limit;

    private final Map<String, Integer> counts = new HashMap<>();
    private long window;

    public synchronized boolean allow(String client) {
        long now = System.currentTimeMillis() / 60_000;
        if (now != window) {
            window = now;
            counts.clear();
        }
        return counts.merge(client, 1, Integer::sum) <= limit;
    }
}
