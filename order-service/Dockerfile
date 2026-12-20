FROM eclipse-temurin:21-jre
WORKDIR /work
COPY target/quarkus-app/lib/ /work/lib/
COPY target/quarkus-app/*.jar /work/
COPY target/quarkus-app/app/ /work/app/
COPY target/quarkus-app/quarkus/ /work/quarkus/
# Short DNS cache: a restarted dependency is reachable again within seconds.
RUN printf "networkaddress.cache.ttl=5\nnetworkaddress.cache.negative.ttl=1\n" > /work/dns.security
EXPOSE 8080
ENTRYPOINT ["java", "-Djava.security.properties=/work/dns.security", "-jar", "/work/quarkus-run.jar"]
