// 테스트용: 메시지를 받으면 예외를 던져 worker 가 죽는 경우를 시험한다.
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => { throw new Error('boom'); });
