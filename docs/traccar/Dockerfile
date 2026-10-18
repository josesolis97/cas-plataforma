# Swagger UI is vendored from the npm registry (integrity-checked) instead of a CDN,
# because users type their Traccar credentials on this page.
FROM node:22-alpine AS ui
WORKDIR /ui
RUN npm pack swagger-ui-dist@5.17.14 && tar xzf swagger-ui-dist-5.17.14.tgz

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=ui /ui/package/swagger-ui.css /ui/package/swagger-ui-bundle.js /usr/share/nginx/html/
COPY index.html openapi.yaml /usr/share/nginx/html/
