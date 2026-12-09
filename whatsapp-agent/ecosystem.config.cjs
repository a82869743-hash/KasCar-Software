// pm2 start whatsapp-agent/ecosystem.config.cjs   (separate process: a WhatsApp problem can never crash the CRM)
module.exports = {
  apps: [{
    name: 'kascar-whatsapp',
    cwd: __dirname,
    script: 'src/index.js',
    node_args: '--max-old-space-size=384',
    max_memory_restart: '450M',
    restart_delay: 5000,
    env: { NODE_ENV: 'production' },
  }],
};
