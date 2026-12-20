package com.retail.order;

import io.quarkus.scheduler.Scheduled;
import io.smallrye.reactive.messaging.MutinyEmitter;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.transaction.Transactional;
import org.eclipse.microprofile.reactive.messaging.Channel;
import org.jboss.logging.Logger;
import java.time.Duration;
import java.util.List;

/** Publishes committed outbox rows to RabbitMQ; a row is marked only after the broker confirms it. */
@ApplicationScoped
public class OutboxPublisher {

    private static final Logger LOG = Logger.getLogger(OutboxPublisher.class);

    @Inject EntityManager em;
    @Inject @Channel("order-events") MutinyEmitter<String> emitter;

    @Scheduled(every = "1s", concurrentExecution = Scheduled.ConcurrentExecution.SKIP)
    @Transactional
    void publish() {
        List<?> rows = em.createNativeQuery("select id,event_type,payload from outbox_events "
                + "where published_at is null order by created_at limit 20 for update skip locked").getResultList();
        for (Object row : rows) {
            Object[] v = (Object[]) row;
            try {
                emitter.send((String) v[2]).await().atMost(Duration.ofSeconds(5));
            } catch (RuntimeException e) {
                LOG.warnf("Outbox event %s not published, will retry: %s", v[0], e.getMessage());
                return;
            }
            em.createNativeQuery("update outbox_events set published_at=now() where id=?1")
                    .setParameter(1, v[0]).executeUpdate();
            LOG.infof("Published %s event=%s", v[1], v[0]);
        }
    }
}
