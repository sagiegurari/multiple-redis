'use strict';

const chai = require('chai');
const assert = chai.assert;
const redis = require('redis');
const events = require('events');
const EventEmitter = events.EventEmitter;
const MultipleRedis = require('../../');

const noop = function noop() {
    return undefined;
};

const emitter = new EventEmitter();
const baseCreate = redis.createClient;
const mockRedis = (process.env.MULTIPLE_REDIS_TEST_USE_REDIS !== 'true');

redis.createClient = function (options) {
    const port = options.socket && options.socket.port;
    const host = options.socket && options.socket.host;
    let redisClient;
    if ((options && options.forceNoMock) || ((!mockRedis) && (host === 'localhost') && (port === 6379) && options && (!options.mock))) {
        redisClient = baseCreate.call(redis, options);
    } else {
        redisClient = new EventEmitter();
    }

    emitter.emit('create', redisClient, port, host, options, function (client) {
        redisClient = client;
    });

    return redisClient;
};

describe('MultipleRedis', function () {
    describe('create', function () {
        it('no input', function () {
            let errorFound = false;

            try {
                MultipleRedis.createClient();
            } catch (error) {
                assert.isDefined(error);
                errorFound = true;
            }

            assert.isTrue(errorFound);
        });

        it('empty array', function () {
            let errorFound = false;

            try {
                MultipleRedis.createClient([]);
            } catch (error) {
                assert.isDefined(error);
                errorFound = true;
            }

            assert.isTrue(errorFound);
        });

        it('too many arguments', function () {
            let errorFound = false;

            try {
                MultipleRedis.createClient([
                    {
                        host: 'localhost1',
                        port: 1234
                    }
                ], {}, {});
            } catch (error) {
                assert.isDefined(error);
                errorFound = true;
            }

            assert.isTrue(errorFound);
        });

        it('redis clients', function () {
            const client = MultipleRedis.createClient([
                {
                    on: noop
                },
                {
                    on: noop
                }
            ]);

            assert.equal(client.clients.length, 2);
        });

        it('redis client', function () {
            const client = MultipleRedis.createClient({
                on: noop
            });

            assert.equal(client.clients.length, 1);
        });

        it('connection info array', function () {
            const client = MultipleRedis.createClient([
                {
                    host: 'localhost1',
                    port: 1234
                },
                {
                    host: 'localhost2',
                    port: 1234
                }
            ]);

            assert.equal(client.clients.length, 2);
        });

        it('connection info array with duplicates', function () {
            const client = MultipleRedis.createClient([
                {
                    host: 'localhost1',
                    port: 1234
                },
                {
                    host: 'localhost2',
                    port: 1234
                },
                {
                    host: 'localhost2',
                    port: 1234
                },
                {
                    host: 'localhost1',
                    port: 1234
                }
            ]);

            assert.equal(client.clients.length, 2);

            client.quit();
        });

        it('connection info array with duplicates no merge', function () {
            const client = MultipleRedis.createClient([
                {
                    host: 'localhost1',
                    port: 1234
                },
                {
                    host: 'localhost2',
                    port: 1234
                },
                {
                    host: 'localhost2',
                    port: 1234
                },
                {
                    host: 'localhost1',
                    port: 1234
                }
            ], {
                mergeDuplicateEndpoints: false
            });

            assert.equal(client.clients.length, 4);

            client.quit();
        });

        it('single connection info', function () {
            const client = MultipleRedis.createClient({
                host: 'localhost',
                port: 1234
            });

            assert.equal(client.clients.length, 1);

            client.quit();
        });

        it('connects clients it creates and handles rejected connection promises', function (done) {
            let connected = false;
            const redisClient = new EventEmitter();
            redisClient.connect = function connect() {
                connected = true;
                return Promise.reject(new Error('connection failed'));
            };
            const overrideClient = function overrideClient(client, port, host, options, setClient) {
                if (host === 'connectTest') {
                    setClient(redisClient);
                    emitter.removeListener('create', overrideClient);
                }
            };
            emitter.on('create', overrideClient);

            MultipleRedis.createClient({
                host: 'connectTest',
                port: 1234
            });

            setImmediate(function verifyConnect() {
                assert.isTrue(connected);
                done();
            });
        });

        it('maps legacy database options and preserves database overrides', function (done) {
            const clientOptions = {};
            const validateCreate = function validateCreate(redisClient, port, host, options) {
                if ((host === 'legacyDb') || (host === 'explicitDb')) {
                    clientOptions[host] = options;
                }
            };
            emitter.on('create', validateCreate);

            MultipleRedis.createClient({
                host: 'legacyDb',
                port: 1234
            }, {
                db: 2
            });
            MultipleRedis.createClient({
                host: 'explicitDb',
                port: 1234
            }, {
                db: 2,
                database: 3
            });

            emitter.removeListener('create', validateCreate);
            assert.equal(clientOptions.legacyDb.database, 2);
            assert.isUndefined(clientOptions.legacyDb.db);
            assert.equal(clientOptions.explicitDb.database, 3);
            assert.isUndefined(clientOptions.explicitDb.db);
            done();
        });

        it('connection info array with options', function (done) {
            let count = 0;
            let client;
            /*jslint unparam: true*/
            const validateCreate = function (redisClient, port, host, options) {
                if ((port === 1234) && (host.indexOf('options') === 0)) {
                    assert.deepEqual(options, {
                        someoption: 123,
                        mergeDuplicateEndpoints: true,
                        disableOfflineQueue: true,
                        socket: {
                            host,
                            port
                        }
                    });

                    count++;
                    if (count === 2) {
                        emitter.removeListener('create', validateCreate);

                        setTimeout(function () {
                            client.quit();
                            client = null;
                            done();
                        }, 0);
                    } else if (count > 2) {
                        assert.fail();
                    }
                }
            };
            /*jslint unparam: false*/

            emitter.on('create', validateCreate);

            client = MultipleRedis.createClient([
                {
                    host: 'options1',
                    port: 1234
                },
                {
                    host: 'options12',
                    port: 1234
                }
            ], {
                someoption: 123
            });
        });

        it('empty options', function (done) {
            let client;

            /*jslint unparam: true*/
            const validateCreate = function (redisClient, port, host, options) {
                assert.isTrue(options.disableOfflineQueue);

                emitter.removeListener('create', validateCreate);

                setTimeout(function () {
                    client.quit();
                    client = null;
                    done();
                }, 0);
            };
            /*jslint unparam: false*/

            emitter.on('create', validateCreate);

            client = MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {});
        });

        it('enable_offline_queue option forced as true', function (done) {
            let client;

            /*jslint unparam: true*/
            const validateCreate = function (redisClient, port, host, options) {
                assert.isFalse(options.disableOfflineQueue);

                emitter.removeListener('create', validateCreate);

                setTimeout(function () {
                    client.quit();
                    client = null;
                    done();
                }, 0);
            };
            /*jslint unparam: false*/

            emitter.on('create', validateCreate);

            client = MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {
                enable_offline_queue: true
            });
        });

        it('preserves the legacy offline queue option', function (done) {
            const validateCreate = function validateCreate(redisClient, port, host, options) {
                assert.isFalse(options.disableOfflineQueue);
                emitter.removeListener('create', validateCreate);
                done();
            };
            emitter.on('create', validateCreate);

            MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {
                disableOfflineQueue: false
            });
        });

        it('client timeout option negative value', function () {
            const client = MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {
                childCommandTimeout: -10
            });

            assert.equal(client.childCommandTimeout, 10000);

            client.quit();
        });

        it('client timeout option samller than 10 seconds', function () {
            const client = MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {
                childCommandTimeout: 6
            });

            assert.equal(client.childCommandTimeout, 6);

            client.quit();
        });

        it('client timeout option bigger than 10 seconds', function () {
            const client = MultipleRedis.createClient({
                host: 'options1',
                port: 1234
            }, {
                childCommandTimeout: 20000
            });

            assert.equal(client.childCommandTimeout, 20000);

            client.quit();
        });

        it('single connection info', function (done) {
            let count = 0;
            let client;

            /*jslint unparam: true*/
            const validateCreate = function (redisClient, port, host, options) {
                if ((port === 1234) && (host === 'singleOption')) {
                    assert.deepEqual(options, {
                        someoption: 'abc',
                        mergeDuplicateEndpoints: true,
                        disableOfflineQueue: true,
                        socket: {
                            host,
                            port
                        }
                    });

                    count++;
                    if (count === 1) {
                        emitter.removeListener('create', validateCreate);

                        setTimeout(function () {
                            client.quit();
                            client = null;
                            done();
                        }, 0);
                    } else if (count > 1) {
                        assert.fail();
                    }
                }
            };
            /*jslint unparam: false*/

            emitter.on('create', validateCreate);

            client = MultipleRedis.createClient({
                host: 'singleOption',
                port: 1234
            }, {
                someoption: 'abc'
            });
        });
    });

    describe('proxy events', function () {
        it('proxy multiple events', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();
            const client = MultipleRedis.createClient([client1, client2]);

            client.on('connect', function (e1Arg1, e1Arg2, e1Arg3) {
                assert.equal(e1Arg1, 1);
                assert.equal(e1Arg2, 2);
                assert.equal(e1Arg3, 'test');

                client.on('end', function (e2Arg1, e2Arg2) {
                    assert.equal(e2Arg1, 'abc');
                    assert.deepEqual(e2Arg2, {
                        key: 'value'
                    });

                    client.quit();
                    done();
                });

                client2.emit('end', 'abc', {
                    key: 'value'
                });
            });

            client1.emit('connect', 1, 2, 'test');
        });
    });

    describe('connect', function () {
        it('connects clients that are not already open', async function () {
            let firstConnected = 0;
            let secondConnected = 0;
            const client1 = new EventEmitter();
            client1.isOpen = false;
            client1.connect = function connect() {
                firstConnected++;
                return Promise.resolve();
            };
            const client2 = new EventEmitter();
            client2.isOpen = true;
            client2.connect = function connect() {
                secondConnected++;
                return Promise.resolve();
            };
            const client = MultipleRedis.createClient([client1, client2]);

            assert.strictEqual(await client.connect(), client);
            assert.equal(firstConnected, 1);
            assert.equal(secondConnected, 0);
        });

        it('destroys all clients', function () {
            let destroyed = 0;
            const client1 = new EventEmitter();
            client1.destroy = function destroy() {
                destroyed++;
            };
            const client2 = new EventEmitter();
            client2.destroy = function destroy() {
                destroyed++;
            };
            const client = MultipleRedis.createClient([client1, client2]);

            client.destroy();
            assert.equal(destroyed, 2);
        });

        it('connect existing clients', function () {
            const client1 = new EventEmitter();
            client1.connected = false;
            client1.server_info = 'server1';
            const client2 = new EventEmitter();
            client2.connected = true;
            client2.server_info = 'server2';
            const client = MultipleRedis.createClient([client1, client2]);

            assert.isTrue(client.connected);
            assert.equal(client.server_info, 'server2');
        });

        it('connect existing not connected clients', function () {
            const client1 = new EventEmitter();
            client1.connected = false;
            client1.server_info = 'server1';
            const client2 = new EventEmitter();
            client2.connected = false;
            client2.server_info = 'server2';
            const client = MultipleRedis.createClient([client1, client2]);

            assert.isFalse(client.connected);
            assert.isNull(client.server_info);
        });

        it('connect via event', function (done) {
            const client1 = new EventEmitter();
            client1.connected = false;
            client1.server_info = 'server1';
            const client2 = new EventEmitter();
            client2.connected = false;
            client2.server_info = 'server2';
            const client = MultipleRedis.createClient([client1, client2]);

            assert.isFalse(client.connected);
            assert.isNull(client.server_info);

            const unbind = client.onAsync('connect', function () {
                assert.isTrue(client.connected);
                assert.equal(client.server_info, 'server1');

                unbind();

                client.onAsync('end', function () {
                    assert.isFalse(client.connected);
                    assert.equal(client.server_info, 'server1');

                    client.onAsync('connect', function () {
                        assert.isTrue(client.connected);
                        assert.equal(client.server_info, 'server2');

                        done();
                    });

                    client2.connected = true;
                    client2.emit('connect');
                });

                client1.connected = false;
                client1.emit('end');
            });

            client1.connected = true;
            client1.emit('connect');
        });

        it('connect for multiple proxy clients', function () {
            const client1 = new EventEmitter();
            client1.connected = false;
            client1.server_info = 'server1';
            const multipleClient1 = MultipleRedis.createClient(client1);

            const client2 = new EventEmitter();
            client2.connected = true;
            client2.server_info = 'server2';
            const multipleClient2 = MultipleRedis.createClient(client2);

            const client3 = new EventEmitter();
            client3.connected = true;
            client3.server_info = 'server3';
            const multipleClient3 = MultipleRedis.createClient(client3);

            assert.isFalse(multipleClient1.connected);
            assert.isNull(multipleClient1.server_info);

            assert.isTrue(multipleClient2.connected);
            assert.equal(multipleClient2.server_info, 'server2');

            assert.isTrue(multipleClient3.connected);
            assert.equal(multipleClient3.server_info, 'server3');
        });
    });

    describe('command', function () {
        describe('args', function () {
            it('more than 2 args with array', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, [['my key'], 'my value']);
                            assert.isFunction(callback);

                            callback(null, 'OK');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.set(['my key'], 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'OK');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('args as array', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, 'OK');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.set(['my key', 'my value'], function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'OK');
                    assert.equal(count, 2);

                    done();
                });
            });
        });

        describe('set', function () {
            it('valid', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, 'OK');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.set('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'OK');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('valid no callback', function () {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, 'OK');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.set('my key', 'my value');

                assert.equal(count, 2);
            });

            it('error', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(new Error());
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.set('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('partial error', function (done) {
                let count = 0;
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, 'OK');
                            } else {
                                callback(new Error());
                            }
                        }
                    };
                };
                const client1 = createClient(true);
                const client2 = createClient(false);
                const client = MultipleRedis.createClient([client1, client2]);

                client.set('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'OK');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('set throw error', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command() {
                            count++;
                            throw new Error();
                        }
                    };
                };
                const client1 = createClient();
                const client = MultipleRedis.createClient(client1);

                client.set('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 1);

                    done();
                });
            });

            it('partial timeout', function (done) {
                let count = 0;
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, 'OK');
                            }
                        }
                    };
                };
                const client1 = createClient(true);
                const client2 = createClient(false);
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.set('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'OK');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('full timeout', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'set');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.set('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 2);

                    done();
                });
            });
        });

        describe('get', function () {
            it('valid', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            callback(null, 'my value');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 1);

                    done();
                });
            });

            it('first only has data', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            if (count === 1) {
                                callback(null, 'my value');
                            } else {
                                callback(null, null);
                            }
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 1);

                    done();
                });
            });

            it('second only has data', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            if (count === 2) {
                                callback(null, 'my value');
                            } else {
                                callback(null, null);
                            }
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                assert.isFalse(client.forceParallel);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('last only has data force parallel', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            switch (count) {
                            case 1:
                                setTimeout(callback, 30000);
                                break;
                            case 2:
                                callback(null, null);
                                break;
                            default:
                                callback(null, 'my value');
                            }
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client3 = createClient();
                const client = MultipleRedis.createClient([client1, client2, client3], {
                    forceParallel: true
                });

                assert.isTrue(client.forceParallel);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 3);

                    done();
                });
            });

            it('last has data force parallel, others timeout/error/null', function (done) {
                this.timeout(100);

                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            const currentCount = count;

                            setTimeout(function () {
                                switch (currentCount) {
                                case 1:
                                    setTimeout(callback, 120000);
                                    break;
                                case 2:
                                    callback(null, null);
                                    break;
                                case 3:
                                    callback(new Error('test'));
                                    break;
                                case 4:
                                    callback();
                                    break;
                                default:
                                    callback(null, 'my value');
                                }
                            }, 1);
                        }
                    };
                };
                const client = MultipleRedis.createClient([
                    createClient(),
                    createClient(),
                    createClient(),
                    createClient(),
                    createClient()
                ], {
                    forceParallel: true
                });

                assert.isTrue(client.forceParallel);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 5);

                    done();
                });
            });

            it('all no data force parallel', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            switch (count) {
                            case 1:
                                setTimeout(callback, 0);
                                break;
                            default:
                                callback(null, null);
                            }
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client3 = createClient();
                const client = MultipleRedis.createClient([client1, client2, client3], {
                    forceParallel: true
                });

                assert.isTrue(client.forceParallel);

                client.get('my key', function (error, response) {
                    assert.isDefined(error);
                    assert.isNull(response);
                    assert.equal(count, 3);

                    done();
                });
            });

            it('valid no callback', function () {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            callback(null, 'my value');
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.get('my key');

                assert.equal(count, 1);
            });

            it('partial timeout', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            if (count > 1) {
                                callback(null, 'my value');
                            }
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('full timeout', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.get('my key', function (error) {
                    assert.isDefined(error);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('error', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            callback(new Error());
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.get('my key', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('partial error', function (done) {
                let count = 0;
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, 'my value');
                            } else {
                                callback(new Error());
                            }
                        }
                    };
                };
                const client1 = createClient(false);
                const client2 = createClient(true);
                const client3 = createClient(true);
                const client = MultipleRedis.createClient([client1, client2, client3]);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 'my value');
                    assert.equal(count, 2);

                    done();
                });
            });

            it('partial error and no output', function (done) {
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            assert.equal(name, 'get');
                            assert.deepEqual(args, ['my key']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, null);
                            } else {
                                callback(new Error());
                            }
                        }
                    };
                };
                const client1 = createClient(false);
                const client2 = createClient(true);
                const client = MultipleRedis.createClient([client1, client2]);

                client.get('my key', function (error, response) {
                    assert.isNull(error);
                    assert.isNull(response);

                    done();
                });
            });
        });

        describe('set and get', function () {
            it('valid', function (done) {
                this.timeout(10000);

                if (mockRedis) {
                    /*jslint unparam: true*/
                    const modifyClient = function (redisClient, port, host, options) {
                        if ((host === 'localhost') && (port === 6379) && options && (!options.mock)) {
                            redisClient.send_command = function (name, args, callback) {
                                if (name === 'set') {
                                    redisClient[args[0]] = args[1];

                                    callback(undefined, 'OK');
                                } else if (name === 'get') {
                                    callback(undefined, redisClient[args[0]]);
                                } else {
                                    callback(new Error('Unsupported'));
                                }
                            };

                            process.nextTick(function () {
                                redisClient.emit('ready');
                            });
                        }
                    };
                    /*jslint unparam: false*/

                    emitter.on('create', modifyClient);

                    const orgDone = done;
                    done = function () {
                        emitter.removeListener('create', modifyClient);
                        orgDone();
                    };
                }

                const client = MultipleRedis.createClient([
                    {
                        host: 'localhost',
                        port: 6379
                    },
                    {
                        host: 'localhost',
                        port: 6379
                    }
                ], {
                    mergeDuplicateEndpoints: false,
                    mock: false
                });

                client.once('ready', function () {
                    client.set('my key', 'my value', function (error1, response1) {
                        if (error1) {
                            assert.fail();
                        }
                        assert.isDefined(response1);

                        setTimeout(function () {
                            client.get('my key', function (error2, response2) {
                                if (error2) {
                                    assert.fail();
                                }
                                assert.equal(response2, 'my value');

                                done();
                            });
                        }, 50);
                    });
                });
            });
        });

        describe('setnx', function () {
            it('valid', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, 1);
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 1);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('first is already set', function (done) {
                let count = 0;
                const createClient = function (response) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, response);
                        }
                    };
                };
                const client1 = createClient(0);
                const client2 = createClient(1);
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 0);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('second is already set', function (done) {
                let count = 0;
                const createClient = function (response) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, response);
                        }
                    };
                };
                const client1 = createClient(1);
                const client2 = createClient(0);
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 1);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('valid no callback', function () {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(null, 1);
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value');

                assert.equal(count, 2);
            });

            it('error', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            callback(new Error());
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('partial error', function (done) {
                let count = 0;
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, 1);
                            } else {
                                callback(new Error());
                            }
                        }
                    };
                };
                const client1 = createClient(true);
                const client2 = createClient(false);
                const client = MultipleRedis.createClient([client1, client2]);

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 1);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('set throw error', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command() {
                            count++;
                            throw new Error();
                        }
                    };
                };
                const client1 = createClient();
                const client = MultipleRedis.createClient(client1);

                client.set('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 1);

                    done();
                });
            });

            it('partial timeout', function (done) {
                let count = 0;
                const createClient = function (valid) {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);

                            if (valid) {
                                callback(null, 1);
                            }
                        }
                    };
                };
                const client1 = createClient(true);
                const client2 = createClient(false);
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isNull(error);
                    assert.equal(response, 1);
                    assert.equal(count, 2);

                    done();
                });
            });

            it('full timeout', function (done) {
                let count = 0;
                const createClient = function () {
                    return {
                        on: noop,
                        send_command(name, args, callback) {
                            count++;

                            assert.equal(name, 'setnx');
                            assert.deepEqual(args, ['my key', 'my value']);
                            assert.isFunction(callback);
                        }
                    };
                };
                const client1 = createClient();
                const client2 = createClient();
                const client = MultipleRedis.createClient([client1, client2], {
                    childCommandTimeout: 10
                });

                client.setnx('my key', 'my value', function (error, response) {
                    assert.isDefined(error);
                    assert.isUndefined(response);
                    assert.equal(count, 2);

                    done();
                });
            });
        });
    });

    describe('multi', function () {
        it('executes each transaction and returns a successful result', async function () {
            const transactionConfigs = [];
            const queuedCommands = [];
            const commands = [['set', 'initial', 'initial value']];
            const options = {
                isolated: true
            };
            const createClient = function createClient(name) {
                return {
                    on: noop,
                    multi(transactionCommands, transactionOptions) {
                        transactionConfigs.push({
                            name,
                            commands: transactionCommands,
                            options: transactionOptions
                        });
                        return {
                            addCommand(args) {
                                queuedCommands.push([name, 'addCommand'].concat(args));
                                return this;
                            },
                            exec() {
                                return Promise.resolve(name);
                            },
                            execAsPipeline() {
                                return Promise.resolve(name + '-pipeline');
                            }
                        };
                    }
                };
            };
            const client = MultipleRedis.createClient([
                createClient('first'),
                createClient('second')
            ]);
            const transaction = client.multi(commands, options);

            assert.equal(await transaction.set('key', 'value', 'EX', 60)
                .hgetall('key')
                .xgroup('CREATE', 'stream', 'group', '$')
                .zadd('scores', 1, 'member')
                .mset('first', '1', 'second', '2')
                .del('first', 'second')
                .exec(), 'first');
            assert.deepEqual(transactionConfigs, [
                {
                    name: 'first',
                    commands,
                    options
                },
                {
                    name: 'second',
                    commands,
                    options
                }
            ]);
            assert.deepEqual(queuedCommands, [
                ['first', 'addCommand', 'SET', 'initial', 'initial value'],
                ['first', 'addCommand', 'SET', 'key', 'value', 'EX', '60'],
                ['first', 'addCommand', 'HGETALL', 'key'],
                ['first', 'addCommand', 'XGROUP', 'CREATE', 'stream', 'group', '$'],
                ['first', 'addCommand', 'ZADD', 'scores', '1', 'member'],
                ['first', 'addCommand', 'MSET', 'first', '1', 'second', '2'],
                ['first', 'addCommand', 'DEL', 'first', 'second'],
                ['second', 'addCommand', 'SET', 'initial', 'initial value'],
                ['second', 'addCommand', 'SET', 'key', 'value', 'EX', '60'],
                ['second', 'addCommand', 'HGETALL', 'key'],
                ['second', 'addCommand', 'XGROUP', 'CREATE', 'stream', 'group', '$'],
                ['second', 'addCommand', 'ZADD', 'scores', '1', 'member'],
                ['second', 'addCommand', 'MSET', 'first', '1', 'second', '2'],
                ['second', 'addCommand', 'DEL', 'first', 'second']
            ]);
            assert.equal(await client.multi().execAsPipeline(), 'first-pipeline');
            const discardedTransaction = client.multi();
            assert.equal(await discardedTransaction.set('key', 'value').discard(), 'OK');
            assert.equal(await discardedTransaction.exec(), 'OK');
        });

        it('supports success callbacks', function (done) {
            const client = MultipleRedis.createClient({
                on: noop,
                multi() {
                    return {
                        exec() {
                            return Promise.resolve('OK');
                        }
                    };
                }
            });

            client.multi().exec(function onExec(error, output) {
                assert.isNull(error);
                assert.equal(output, 'OK');

                const discardedTransaction = client.multi();
                discardedTransaction.discard(function onDiscard(discardError, discardOutput) {
                    assert.isNull(discardError);
                    assert.equal(discardOutput, 'OK');

                    discardedTransaction.exec(function onDiscardedExec(execError, execOutput) {
                        assert.isNull(execError);
                        assert.equal(execOutput, 'OK');
                        done();
                    });
                });
            });
        });

        it('transforms HGETALL transaction replies', async function () {
            const redisClient = {
                on: noop,
                multi() {
                    return {
                        addCommand() {
                            return this;
                        },
                        exec() {
                            return Promise.resolve([['field', 'value'], 'extra']);
                        }
                    };
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            assert.deepEqual(await client.multi().hgetall('key').exec(), [
                {
                    field: 'value'
                },
                'extra'
            ]);
        });

        it('reports unsupported transaction command queues', async function () {
            const redisClient = {
                on: noop,
                multi() {
                    return {
                        exec() {
                            return Promise.resolve([]);
                        }
                    };
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            try {
                await client.multi().set('key', 'value').exec();
                assert.fail('Expected unsupported transaction queue error');
            } catch (error) {
                assert.match(error.message, /does not support command: set/);
            }
        });

        it('supports callbacks and returns an error when all transactions fail', function (done) {
            const createClient = function createClient() {
                return {
                    on: noop,
                    multi() {
                        return {
                            exec() {
                                return Promise.reject(new Error('transaction failed'));
                            }
                        };
                    }
                };
            };
            const client = MultipleRedis.createClient([
                createClient(),
                createClient()
            ]);

            client.multi().exec(function onExec(error) {
                assert.equal(error.message, 'transaction failed');

                client.clients = [];
                client.multi().exec().then(function onUnexpectedSuccess() {
                    done(new Error('Expected empty transaction failure'));
                }, function onEmptyFailure(emptyError) {
                    assert.equal(emptyError.message, 'No Redis transactions available.');
                    done();
                });
            });
        });
    });

    describe('createCommandCallback', function () {
        it('timeout', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop
                }
            ], {
                childCommandTimeout: 10
            });

            const globalState = {};
            const clientState = {};

            const callback = client.createCommandCallback(function () {
                assert.isDefined(globalState.redisError);

                done();
            }, globalState, clientState);

            assert.isFunction(callback);
        });

        it('ignore timeout', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop
                }
            ], {
                childCommandTimeout: 10
            });

            const globalState = {};
            const clientState = {
                ignore: true
            };

            const callback = client.createCommandCallback(function () {
                assert.fail();
            }, globalState, clientState);

            assert.isFunction(callback);

            setTimeout(function () {
                assert.isUndefined(globalState.redisError);

                done();
            }, 20);
        });

        it('wrapper called twice', function () {
            const client = MultipleRedis.createClient([
                {
                    on: noop
                }
            ], {
                childCommandTimeout: 10
            });

            const globalState = {};
            const clientState = {};

            const called = false;
            const callback = client.createCommandCallback(function () {
                if (called) {
                    assert.fail();
                }
            }, globalState, clientState);

            callback(null, 1);

            callback(null, 2);

            assert.isTrue(clientState.ignore);
        });
    });

    describe('invokeCommandOnClient', function () {
        it('exception thrown', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop,
                    send_command() {
                        throw new Error('test');
                    }
                }
            ]);

            const globalState = {};

            client.invokeCommandOnClient({
                client: client.clients[0],
                getCommand: true,
                clientState: {},
                globalState,
                callback() {
                    assert.isDefined(globalState.redisError);
                    assert.strictEqual(globalState.redisError.message, 'test');

                    done();
                }
            });
        });

        it('ignore exception thrown', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop,
                    send_command() {
                        throw new Error('test');
                    }
                }
            ], {
                childCommandTimeout: 10
            });

            const clientState = {
                ignore: true
            };

            client.invokeCommandOnClient({
                client: client.clients[0],
                getCommand: true,
                clientState,
                globalState: {},
                callback() {
                    assert.fail();
                }
            });

            setTimeout(done, 20);
        });

        it('ignore output', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop,
                    send_command(name, args, callback) {
                        callback(null, 1);
                    }
                }
            ], {
                childCommandTimeout: 10
            });

            const clientState = {
                ignore: true
            };

            client.invokeCommandOnClient({
                client: client.clients[0],
                getCommand: true,
                clientState,
                globalState: {},
                callback() {
                    assert.fail();
                }
            });

            setTimeout(done, 20);
        });

        it('empty output', function (done) {
            const client = MultipleRedis.createClient([
                {
                    on: noop,
                    send_command(name, args, callback) {
                        callback();
                    }
                }
            ], {
                childCommandTimeout: 10
            });

            client.invokeCommandOnClient({
                client: client.clients[0],
                getCommand: true,
                clientState: {},
                globalState: {},
                callback(error) {
                    assert.isDefined(error);

                    done();
                }
            });
        });

        it('preserves typed arguments in raw commands', function (done) {
            const redisClient = {
                on: noop,
                expire() {
                    assert.fail('Expected the raw Redis command API');
                },
                sendCommand(args) {
                    assert.deepEqual(args, ['EXPIRE', 'my key', '60']);
                    return Promise.resolve(1);
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'expire',
                args: ['my key', 60],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 1);

                    done();
                }
            });
        });

        it('preserves variadic legacy arguments in modern Redis commands', function (done) {
            const commandArgs = [];
            const redisClient = {
                on: noop,
                sendCommand(args) {
                    commandArgs.push(args);
                    return Promise.resolve(args[0] === 'DEL' ? 2 : 'OK');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.mset('first', '1', 'second', '2', function onMset(error, output) {
                assert.isNull(error);
                assert.equal(output, 'OK');
                assert.deepEqual(commandArgs[0], ['MSET', 'first', '1', 'second', '2']);

                client.del('first', 'second', function onDel(delError, delOutput) {
                    assert.isNull(delError);
                    assert.equal(delOutput, 2);
                    assert.deepEqual(commandArgs[1], ['DEL', 'first', 'second']);
                    done();
                });
            });
        });

        it('flattens arrays and option objects while retaining buffers', function (done) {
            const redisClient = {
                on: noop,
                sendCommand(args) {
                    assert.deepEqual(args, ['SET', 'key', Buffer.from('value'), 'EX', '60', 'NX']);
                    return Promise.resolve('OK');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.set('key', Buffer.from('value'), {
                EX: 60,
                NX: true,
                XX: false
            }, function onSet(error, output) {
                assert.isNull(error);
                assert.equal(output, 'OK');
                done();
            });
        });

        it('flattens legacy array arguments', function (done) {
            const redisClient = {
                on: noop,
                sendCommand(args) {
                    assert.deepEqual(args, ['MSET', 'first', '1', 'second', '2']);
                    return Promise.resolve('OK');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'mset',
                args: [['first', '1', 'second', '2']],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 'OK');
                    done();
                }
            });
        });

        it('flattens Map arguments for HSET', function (done) {
            const redisClient = {
                on: noop,
                sendCommand(args) {
                    assert.deepEqual(args, ['HSET', 'key', 'field', 'value']);
                    return Promise.resolve(1);
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'hset',
                args: ['key', new Map([['field', 'value']])],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 1);
                    done();
                }
            });
        });

        it('returns null for an empty HGETALL reply', function (done) {
            const redisClient = {
                on: noop,
                sendCommand() {
                    return Promise.resolve([]);
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.hgetall('missing', function onHgetall(error, output) {
                assert.isNull(error);
                assert.isNull(output);
                done();
            });
        });

        it('bridges modern Redis Pub/Sub methods to legacy events', function (done) {
            const redisClient = new EventEmitter();
            let messageListener;
            const patternListeners = [];
            const channelListeners = [];
            redisClient.subscribe = function subscribe(channels, listener) {
                assert.equal(channels, 'channel');
                channelListeners.push(listener);
                messageListener = listener;
                return Promise.resolve();
            };
            redisClient.pSubscribe = function pSubscribe(pattern, listener) {
                patternListeners.push(listener);
                return Promise.resolve();
            };
            redisClient.unsubscribe = function unsubscribe(channels) {
                assert.equal(channels, 'channel');
                return Promise.resolve();
            };
            redisClient.sendCommand = function sendCommand() {
                assert.fail('Expected the Redis Pub/Sub API');
            };
            const client = MultipleRedis.createClient(redisClient);
            let psubscribeEvents = 0;

            client.once('subscribe', function onSubscribe(channel, count) {
                assert.equal(channel, 'channel');
                assert.equal(count, 1);
            });
            client.once('message', function onMessage(channel, message) {
                assert.equal(channel, 'channel');
                assert.equal(message, 'value');

                client.on('psubscribe', function onPsubscribe(pattern, count) {
                    if (pattern === 'first*') {
                        assert.equal(count, 1);
                    } else {
                        assert.equal(pattern, 'second*');
                        assert.equal(count, 2);
                    }
                    psubscribeEvents++;
                });
                client.once('pmessage', function onPmessage(pattern, matchedChannel, patternMessage) {
                    assert.equal(pattern, 'second*');
                    assert.equal(matchedChannel, 'channel');
                    assert.equal(patternMessage, 'pattern value');
                    assert.equal(psubscribeEvents, 2);

                    client.once('unsubscribe', function onUnsubscribe(channel, count) {
                        assert.equal(channel, 'channel');
                        assert.equal(count, 0);
                        done();
                    });
                    client.unsubscribe('channel');
                });
                client.psubscribe('first*', 'second*');
                setImmediate(function emitPatternMessage() {
                    patternListeners[1]('pattern value', 'channel');
                });
            });

            client.subscribe('channel');
            client.subscribe('channel');
            assert.strictEqual(channelListeners[0], channelListeners[1]);
            setImmediate(function emitMessage() {
                messageListener('value', 'channel');
            });
        });

        it('uses raw command arrays for modern Redis clients', function (done) {
            const redisClient = {
                on: noop,
                hGetAll() {
                    assert.fail('Expected the raw Redis command API');
                },
                sendCommand(args) {
                    assert.deepEqual(args, ['HGETALL', 'my key']);
                    return Promise.resolve(['field', 'value']);
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'hgetall',
                args: ['my key'],
                getCommand: true,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.deepEqual(output, {
                        field: 'value'
                    });

                    done();
                }
            });
        });

        it('uses raw commands on legacy clients without invoking getters', function (done) {
            const redisClient = baseCreate.call(redis, {});
            redisClient.sendCommand = function sendCommand(args) {
                assert.deepEqual(args, ['HGETALL', 'my key']);
                return Promise.resolve(['field', 'value']);
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'hgetall',
                args: ['my key'],
                getCommand: true,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.deepEqual(output, {
                        field: 'value'
                    });

                    done();
                }
            });
        });

        it('preserves command families and their subcommand tokens', function (done) {
            const redisClient = {
                on: noop,
                xGroupCreate() {
                    assert.fail('Expected the raw Redis command API');
                },
                sendCommand(args) {
                    assert.deepEqual(args, ['XGROUP', 'CREATE', 'stream', 'group', '$']);
                    return Promise.resolve('OK');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'xgroup',
                args: ['CREATE', 'stream', 'group', '$'],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 'OK');

                    done();
                }
            });
        });

        it('uses raw commands for commands without a generated method', function (done) {
            const redisClient = {
                on: noop,
                sendCommand(args) {
                    assert.deepEqual(args, ['SUBSTR', 'my key', '1', '2']);
                    return Promise.resolve('value');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'substr',
                args: ['my key', 1, 2],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 'value');

                    done();
                }
            });
        });

        it('preserves legacy sorted set arguments', function (done) {
            const redisClient = {
                on: noop,
                zAdd() {
                    assert.fail('Expected the legacy ZADD command format');
                },
                sendCommand(args) {
                    assert.deepEqual(args, ['ZADD', 'scores', '1', 'member']);
                    return Promise.resolve(1);
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'zadd',
                args: ['scores', 1, 'member'],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 1);

                    done();
                }
            });
        });

        it('preserves legacy set option tokens', function (done) {
            const redisClient = {
                on: noop,
                set() {
                    assert.fail('Expected legacy SET option tokens');
                },
                sendCommand(args) {
                    assert.deepEqual(args, ['SET', 'key', 'value', 'EX', '60']);
                    return Promise.resolve('OK');
                }
            };
            const client = MultipleRedis.createClient(redisClient);

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'set',
                args: ['key', 'value', 'EX', 60],
                getCommand: false,
                clientState: {},
                globalState: {},
                callback(error, output) {
                    assert.isNull(error);
                    assert.equal(output, 'OK');

                    done();
                }
            });
        });

        it('reports unsupported redis commands', function (done) {
            const redisClient = {
                on: noop
            };
            const client = MultipleRedis.createClient(redisClient);
            const globalState = {};

            client.invokeCommandOnClient({
                client: redisClient,
                command: 'unsupported',
                args: [],
                getCommand: false,
                clientState: {},
                globalState,
                callback() {
                    assert.equal(globalState.redisError.message, 'Redis client does not support command: unsupported');

                    done();
                }
            });
        });
    });

    describe('resetState', function () {
        it('all connected, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', done);

            assert.isFalse(client.connected);

            client.resetState(true);

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);
        });

        it('all connected but not ready, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = false;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client.resetState(true);

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);

            setTimeout(done, 50);
        });

        it('all connected, not a ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client.resetState();

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);

            setTimeout(done, 50);
        });

        it('not all connected, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = false;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client.resetState(true);

            assert.isTrue(client.connected);
            assert.isFalse(client.allConnected);

            setTimeout(done, 50);
        });

        it('not all connected, not a ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = false;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client.resetState();

            assert.isTrue(client.connected);
            assert.isFalse(client.allConnected);

            setTimeout(done, 50);
        });
    });

    describe('onready', function () {
        it('all connected, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', done);

            assert.isFalse(client.connected);

            client1.emit('ready');

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);
        });

        it('all connected but not ready, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = false;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client1.emit('ready');

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);

            setTimeout(done, 50);
        });

        it('not all connected, ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = false;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client1.emit('ready');

            assert.isTrue(client.connected);
            assert.isFalse(client.allConnected);

            setTimeout(done, 50);
        });
    });

    describe('onconnect', function () {
        it('all connected, not a ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = true;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client1.emit('connect');

            assert.isTrue(client.connected);
            assert.isTrue(client.allConnected);

            setTimeout(done, 50);
        });

        it('not all connected, not a ready event', function (done) {
            const client1 = new EventEmitter();
            const client2 = new EventEmitter();

            const client = MultipleRedis.createClient([
                client1,
                client2
            ]);

            client1.connected = true;
            client2.connected = false;

            client1.ready = true;
            client2.ready = true;

            client.once('all-ready', function () {
                assert.fail();
            });

            assert.isFalse(client.connected);

            client1.emit('connect');

            assert.isTrue(client.connected);
            assert.isFalse(client.allConnected);

            setTimeout(done, 50);
        });
    });
});
