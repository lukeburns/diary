// A local DHT for two diary instances on one machine. Prints the bootstrap list and stays up.
import createTestnet from 'hyperdht/testnet.js'
const net = await createTestnet(3)
console.log(JSON.stringify(net.bootstrap))
process.on('SIGTERM', async () => { await net.destroy(); process.exit(0) })
setInterval(() => {}, 60000)
