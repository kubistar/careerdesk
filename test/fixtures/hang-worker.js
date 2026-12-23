// 테스트용: 메시지를 받으면 영원히 돌아서 5초 제한(terminate)을 시험한다.
import { parentPort } from 'node:worker_threads';
parentPort.on('message', () => { for (;;) { /* 무한 루프 */ } });
