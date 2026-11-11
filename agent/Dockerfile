# Placeholder until lane A (Task A1) builds the Agent SDK server image.
FROM node:22-slim
USER node
EXPOSE 8080
CMD ["node","-e","require('http').createServer((q,s)=>s.end('stub')).listen(8080)"]
