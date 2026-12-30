'use strict';

const chai = require('chai');
const assert = chai.assert;
const path = require('path');
const events = require('events');
const EventEmitter = events.EventEmitter;
const childProcess = require('child_process');
const redis = require('redis');
const MultipleRedis = require('../../');

describe('Integration Tests', function () {
    const killRedisEnabled = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_KILL_ENABLED === 'true';

    const redis1Host = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_HOST1;
    let redis1Port = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_PORT1;
    if (redis1Port) {
        redis1Port = parseInt(redis1Port, 10);
    } else {
        redis1Port = 6379;
    }

    const redis2Host = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_HOST2;
    let redis2Port = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_PORT2;
    if (redis2Port) {
        redis2Port = parseInt(redis2Port, 10);
    } else {
        redis2Port = 6379;
    }

    const authPass = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_AUTH_PASS;
    const options = {
        forceNoMock: true
    };
    if (authPass) {
        options.password = authPass;
    }

    let redisPorts = process.env.MULTIPLE_REDIS_TEST_INTEGRATION_PORTS;
    if (redisPorts) {
        redisPorts = redisPorts.split(',');
    }

    if (process.env.CI && (!redis1Host || !redis2Host || !process.env.MULTIPLE_REDIS_TEST_INTEGRATION_PORT1 || !process.env.MULTIPLE_REDIS_TEST_INTEGRATION_PORT2)) {
        throw new Error('Redis integration endpoints must be configured in CI');
    }

    if (redis1Host && redis1Port && redis2Host && redis2Port) {
        it('executes transactions on both Redis instances', async function () {
            this.timeout(10000);
            const client = MultipleRedis.createClient([
                {
                    host: redis1Host,
                    port: redis1Port
                },
                {
                    host: redis2Host,
                    port: redis2Port
                }
            ], options);
            client.on('error', function ignoreRedisError() {
                return undefined;
            });

            try {
                await new Promise(function waitForReady(resolve) {
                    client.once('all-ready', resolve);
                });
                assert.equal(client.clients.length, 2);
                const key = 'TESTKEY:transaction';
                let callbackOutput;
                const output = await client.multi()
                    .set(key, 'value')
                    .expire(key, 60)
                    .exec(function onExec(error, value) {
                        assert.isNull(error);
                        callbackOutput = value;
                    });
                assert.deepEqual(output, ['OK', 1]);
                assert.deepEqual(callbackOutput, output);

                const values = await Promise.all(client.clients.map(function readValue(redisClient) {
                    return redisClient.get(key);
                }));
                assert.deepEqual(values, ['value', 'value']);
                const ttls = await Promise.all(client.clients.map(function readTtl(redisClient) {
                    return redisClient.ttl(key);
                }));
                ttls.forEach(function validateTtl(ttl) {
                    assert.isAbove(ttl, 0);
                });

                let transactionError;
                try {
                    await client.multi().incr(key).exec();
                } catch (error) {
                    transactionError = error;
                }
                assert.instanceOf(transactionError, Error);
                assert.match(transactionError.message, /error/i);
            } finally {
                await Promise.all(client.clients.map(function closeClient(redisClient) {
                    return redisClient.quit();
                }));
            }
        });
    }

    if (redis1Host && redis1Port && redis2Host && redis2Port) {
        it('publishes and subscribes using Redis 6 Pub/Sub APIs', async function () {
            this.timeout(5000);
            const channel = 'TESTCHANNEL:' + process.pid + ':' + Date.now();
            const publisher = redis.createClient({
                forceNoMock: true,
                socket: {
                    host: redis1Host,
                    port: redis1Port
                }
            });
            publisher.on('error', function ignoreRedisError() {
                return undefined;
            });
            const subscriber = MultipleRedis.createClient([
                {
                    host: redis1Host,
                    port: redis1Port
                },
                {
                    host: redis2Host,
                    port: redis2Port
                }
            ], options);
            subscriber.on('error', function ignoreRedisError() {
                return undefined;
            });

            try {
                await Promise.all([
                    publisher.connect(),
                    new Promise(function waitForReady(resolve) {
                        subscriber.once('all-ready', resolve);
                    })
                ]);
                const message = new Promise(function waitForMessage(resolve) {
                    subscriber.once('message', function onMessage(channelValue, messageValue) {
                        resolve({
                            channel: channelValue,
                            message: messageValue
                        });
                    });
                });
                await subscriber.subscribe(channel);
                await publisher.publish(channel, 'Redis 6 message');
                assert.deepEqual(await message, {
                    channel,
                    message: 'Redis 6 message'
                });
                await subscriber.unsubscribe(channel);
            } finally {
                await Promise.all([
                    subscriber.close(),
                    publisher.close()
                ]);
            }
        });

        it('executes callback and promise commands against both Redis instances', async function () {
            this.timeout(5000);

            const redisClient = MultipleRedis.createClient([
                {
                    host: redis1Host,
                    port: redis1Port
                },
                {
                    host: redis2Host,
                    port: redis2Port
                }
            ], options);
            redisClient.on('error', function ignoreRedisError() {
                return undefined;
            });

            try {
                await new Promise(function waitForReady(resolve) {
                    redisClient.once('all-ready', resolve);
                });
                assert.isTrue(redisClient.connected);

                const key = 'TESTKEY:TEST1:' + process.pid + ':' + Date.now();
                await redisClient.set(key, 'test value');
                await redisClient.expire(key, 100);
                assert.equal(await redisClient.get(key), 'test value');

                let callbackOutput;
                await new Promise(function waitForCallback(resolve, reject) {
                    redisClient.get(key, function onRead(readError, output) {
                        if (readError) {
                            return reject(readError);
                        }

                        callbackOutput = output;
                        resolve();
                    });
                });
                assert.equal(callbackOutput, 'test value');

                const multiKey = key + ':multi';
                const multiOutput = await redisClient.multi()
                    .set(multiKey, 'transaction value', 'EX', 60)
                    .get(multiKey)
                    .zadd(multiKey + ':scores', 1, 'member')
                    .exec();
                assert.deepEqual(multiOutput, ['OK', 'transaction value', 1]);
            } finally {
                await redisClient.close();
            }
        });
    }

    if (process.env.MULTIPLE_REDIS_TEST_INTEGRATION_CONF && killRedisEnabled && (redisPorts.length > 1)) {
        it('pub/sub - redis killed', function (done) {
            this.timeout(90000);

            const publisherOptions = Object.assign({}, options, {
                socket: {
                    host: 'localhost',
                    port: parseInt(redisPorts[0], 10)
                }
            });
            const publisher = redis.createClient(publisherOptions);

            publisher.on('error', function () {
                return undefined;
            });
            publisher.connect().catch(function ignoreConnectionError() {
                return undefined;
            });

            const connectionInfo = [];
            redisPorts.forEach(function (redisPort) {
                connectionInfo.push({
                    host: 'localhost',
                    port: parseInt(redisPort, 10)
                });
            });

            const redisClient = MultipleRedis.createClient(connectionInfo, options);

            redisClient.on('error', function () {
                return undefined;
            });

            redisClient.once('connect', function () {
                setTimeout(function () {
                    assert.isTrue(redisClient.connected);

                    redisClient.once('subscribe', function () {
                        redisClient.on('message', function (channel, message) {
                            if (channel === 'test') {
                                assert.isTrue(((message === '1') || (message === '2') || (message === 'end')));

                                if (message === 'end') {
                                    redisClient.removeAllListeners('message');

                                    publisher.quit();
                                    redisClient.quit();

                                    done();
                                }
                            }
                        });

                        publisher.publish('test', '1');

                        setTimeout(function () {
                            publisher.publish('test', '2');

                            setTimeout(function () {
                                childProcess.execFile(path.join(__dirname, '../helper/kill_redis.sh'), [
                                    redisPorts[0]
                                ], function (killError) {
                                    assert.isNull(killError);

                                    const emitter = new EventEmitter();

                                    let readyCount = 0;
                                    emitter.on('ready', function () {
                                        readyCount++;

                                        if (readyCount === 2) {
                                            emitter.removeAllListeners('ready');

                                            setTimeout(function () {
                                                publisher.publish('test', 'end');
                                            }, 250);
                                        }
                                    });

                                    publisher.once('connect', function () {
                                        emitter.emit('ready');
                                    });

                                    redisClient.once('subscribe', function () {
                                        emitter.emit('ready');
                                    });

                                    childProcess.execFile(path.join(__dirname, '../helper/start_redis.sh'), [
                                        redisPorts[0],
                                        process.env.MULTIPLE_REDIS_TEST_INTEGRATION_CONF
                                    ]);
                                });
                            }, 250);
                        }, 100);
                    });

                    redisClient.subscribe('test');
                }, 500);
            });
        });
    }
});
