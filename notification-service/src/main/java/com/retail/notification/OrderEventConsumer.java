package com.retail.notification;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.smallrye.reactive.messaging.annotations.Blocking;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import org.eclipse.microprofile.reactive.messaging.Incoming;
import org.jboss.logging.Logger;
import java.io.IOException;

/** Consumes order events; redelivery is harmless because (order_id, event_type) is unique. */
@ApplicationScoped
public class OrderEventConsumer {

    private static final Logger LOG = Logger.getLogger(OrderEventConsumer.class);

    @Inject ObjectMapper json;
    @Inject NotificationResource notifications;

    @Incoming("order-events")
    @Blocking
    public void receive(byte[] payload) throws IOException {
        var event = json.readValue(payload, NotificationResource.NotificationRequest.class);
        notifications.create(event);
        LOG.infof("Stored %s for order %s", event.eventType(), event.orderId());
    }
}
