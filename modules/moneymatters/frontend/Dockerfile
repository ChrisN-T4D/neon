# Money Matters' web front (MoneyMatter / budget-tracker, AGPL-3.0, the official image) with one change: Neon's address may frame it.
FROM letehaha/budget-tracker-fe:v0.33.15
USER root
RUN sed -i "s/frame-ancestors 'none'/frame-ancestors 'self' __NEON_ORIGIN__/g; /add_header X-Frame-Options \"SAMEORIGIN\" always;/d" /etc/nginx/templates/nginx.conf.template \
  && ! grep -q "X-Frame-Options" /etc/nginx/templates/nginx.conf.template && grep -q "frame-ancestors 'self' __NEON_ORIGIN__" /etc/nginx/templates/nginx.conf.template \
  && chown nginx:nginx /etc/nginx/templates/nginx.conf.template
COPY --chmod=755 neon-entrypoint.sh /usr/local/bin/neon-entrypoint.sh
USER nginx
ENTRYPOINT ["/usr/local/bin/neon-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]
