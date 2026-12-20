package com.retail.gateway;

import jakarta.enterprise.context.ApplicationScoped;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import java.util.List;
import java.util.Optional;

/** Maps public path prefixes to the service that owns them. Unlisted paths are not exposed. */
@ApplicationScoped
public class RouteTable {

    public record Route(String prefix, String service, String baseUrl) {}

    private final List<Route> routes;

    public RouteTable(@ConfigProperty(name = "app.catalog-base-url") String catalog,
                      @ConfigProperty(name = "app.order-base-url") String order,
                      @ConfigProperty(name = "app.ai-base-url") String ai) {
        routes = List.of(
                new Route("/api/products", "catalog-service", catalog),
                new Route("/api/categories", "catalog-service", catalog),
                new Route("/api/admin/products", "catalog-service", catalog),
                new Route("/api/admin/categories", "catalog-service", catalog),
                new Route("/api/orders", "order-service", order),
                new Route("/api/chat", "ai-rag-service", ai),
                new Route("/api/admin/knowledge", "ai-rag-service", ai));
    }

    public Optional<Route> match(String path) {
        return routes.stream()
                .filter(r -> path.equals(r.prefix()) || path.startsWith(r.prefix() + "/"))
                .findFirst();
    }

}
