FROM nginx:1.27-alpine
ENV NGINX_RESOLVER=127.0.0.11 SVC_SUFFIX=""
COPY default.conf.template /etc/nginx/templates/default.conf.template
COPY public/ /usr/share/nginx/html/
COPY --from=faq faq-sample.json /usr/share/nginx/html/faq-sample.json
EXPOSE 80
