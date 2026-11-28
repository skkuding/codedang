import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import {
  AmqpConnection,
  Nack,
  type SubscriberHandler
} from '@golevelup/nestjs-rabbitmq'
import { Span, TraceService } from 'nestjs-otel'
import {
  CONSUME_CHANNEL,
  EXCHANGE,
  ORIGIN_HANDLER_NAME,
  RESULT_KEY,
  RESULT_QUEUE,
  CHECK_EXCHANGE,
  CHECK_RESULT_KEY,
  CHECK_RESULT_QUEUE,
  CHECK_KEY,
  CHECK_MESSAGE_TYPE,
  RUN_MESSAGE_TYPE,
  USER_TESTCASE_MESSAGE_TYPE,
  JUDGE_MESSAGE_TYPE,
  MESSAGE_PRIORITY_HIGH,
  MESSAGE_PRIORITY_MIDDLE,
  MESSAGE_PRIORITY_LOW,
  SUBMISSION_MESSAGE_TYPE,
  RUN_SUBMISSION_MESSAGE_TYPE,
  DEFAULT_SUBMISSION_KEY,
  MANDEULDANG_EXCHANGE,
  MANDEULDANG_REQUEST_KEY,
  MANDEULDANG_RESULT_KEY,
  MANDEULDANG_RESULT_QUEUE,
  MANDEULDANG_GENERATOR_MESSAGE_TYPE,
  MANDEULDANG_VALIDATOR_MESSAGE_TYPE,
  MANDEULDANG_SOLUTION_MESSAGE_TYPE
} from '@libs/constants'

@Injectable()
export class JudgeAMQPService {
  private readonly logger = new Logger(JudgeAMQPService.name)

  constructor(
    private readonly amqpConnection: AmqpConnection,
    private readonly traceService: TraceService,
    private readonly configService: ConfigService
  ) {}

  startSubscription() {
    const handleJudgeMessage: SubscriberHandler<object> = async (msg, raw) => {
      if (!msg || !raw) {
        this.logger.error('Received empty judge message')
        return new Nack(false)
      }

      try {
        // 메시지 타입에 따라 적절한 핸들러로 라우팅
        const type = raw.properties?.type
        const handlerMap = this.getMessageHandlerMap()

        const handler = handlerMap[type]

        if (!handler) {
          this.logger.error(
            `Unknown MessageType found: ${raw.properties?.type}`
          )
          return new Nack(false)
        }

        await handler(msg)
        return
      } catch (error) {
        this.logger.error(error, 'Unexpected error in message handler')
        return new Nack()
      }
    }

    this.amqpConnection.createSubscriber<object>(
      handleJudgeMessage,
      {
        exchange: EXCHANGE,
        routingKey: RESULT_KEY,
        queue: RESULT_QUEUE,
        queueOptions: {
          channel: CONSUME_CHANNEL
        }
      },
      ORIGIN_HANDLER_NAME
    )
  }

  /**
   * 채점 요청 메시지를 발행합니다.
   */
  @Span()
  async publishJudgeRequestMessage(
    judgeRequest: object,
    submissionId: number,
    isTest = false,
    isUserTest = false,
    isRejudge = false
  ): Promise<void> {
    const span = this.traceService.startSpan(
      'publishJudgeRequestMessage.publish'
    )
    span.setAttributes({ submissionId })

    await this.amqpConnection.publish(
      EXCHANGE,
      this.calculateRoutingKey(isTest, isUserTest, isRejudge),
      judgeRequest,
      {
        messageId: String(submissionId),
        persistent: true,
        type: this.calculateMessageType(isTest, isUserTest),
        priority: this.calculateMessagePriority(isTest, isUserTest, isRejudge)
      }
    )
    span.end()
  }

  /**
   * 메시지 타입을 계산하여 반환
   */
  private calculateMessageType(isTest: boolean, isUserTest: boolean) {
    if (isTest) return RUN_MESSAGE_TYPE
    if (isUserTest) return USER_TESTCASE_MESSAGE_TYPE
    return JUDGE_MESSAGE_TYPE
  }

  /**
   * 채점 workload에 맞는 request queue routing key를 선택합니다.
   * 새 workload key가 없는 기존 배포에서는 모든 요청을 submission routing
   * key로 보내 단일 queue 동작을 유지합니다.
   */
  private calculateRoutingKey(
    isTest: boolean,
    isUserTest: boolean,
    isRejudge: boolean
  ) {
    if (isRejudge) return this.getRoutingKey('REJUDGE_KEY')
    if (isTest || isUserTest) return this.getRoutingKey('TEST_KEY')
    return this.getRoutingKey('SUBMISSION_KEY')
  }

  private getRoutingKey(key: 'SUBMISSION_KEY' | 'TEST_KEY' | 'REJUDGE_KEY') {
    return (
      this.configService.get<string>(key) ??
      this.configService.get<string>('JUDGE_SUBMISSION_ROUTING_KEY') ??
      DEFAULT_SUBMISSION_KEY
    )
  }

  /**
   * 메시지 우선순위를 계산하여 반환
   */
  private calculateMessagePriority(
    isTest: boolean,
    isUserTest: boolean,
    isRejudge: boolean
  ) {
    // 재채점인 경우 항상 LOW priority
    if (isRejudge) {
      return MESSAGE_PRIORITY_LOW
    }

    const msgType = this.calculateMessageType(isTest, isUserTest)

    switch (msgType) {
      case JUDGE_MESSAGE_TYPE:
        return MESSAGE_PRIORITY_HIGH
      case RUN_MESSAGE_TYPE:
      case USER_TESTCASE_MESSAGE_TYPE:
        return MESSAGE_PRIORITY_MIDDLE
      default:
        return MESSAGE_PRIORITY_LOW
    }
  }

  /**
   * 메시지 핸들러 설정
   */
  setMessageHandlers(handlers: {
    onRunMessage?: (msg: object, isUserTest: boolean) => Promise<void>
    onRunSubmissionMessage?: (msg: object) => Promise<void>
    onJudgeMessage?: (msg: object) => Promise<void>
    onSubmissionMessage?: (msg: object) => Promise<void>
  }) {
    this.messageHandlers = handlers
  }

  private messageHandlers?: {
    onRunMessage?: (msg: object, isUserTest: boolean) => Promise<void>
    onRunSubmissionMessage?: (msg: object) => Promise<void>
    onJudgeMessage?: (msg: object) => Promise<void>
    onSubmissionMessage?: (msg: object) => Promise<void>
  }

  private getMessageHandlerMap(): Record<
    string,
    ((msg: object) => Promise<void>) | undefined
  > {
    const onRunMessage = this.messageHandlers?.onRunMessage

    return {
      [RUN_MESSAGE_TYPE]: onRunMessage
        ? (msg: object) => onRunMessage(msg, false)
        : undefined,
      [USER_TESTCASE_MESSAGE_TYPE]: onRunMessage
        ? (msg: object) => onRunMessage(msg, true)
        : undefined,
      [RUN_SUBMISSION_MESSAGE_TYPE]:
        this.messageHandlers?.onRunSubmissionMessage,
      [JUDGE_MESSAGE_TYPE]: this.messageHandlers?.onJudgeMessage,
      [SUBMISSION_MESSAGE_TYPE]: this.messageHandlers?.onSubmissionMessage
    }
  }
}

@Injectable()
export class CheckAMQPService {
  private readonly logger = new Logger(CheckAMQPService.name)

  constructor(
    private readonly amqpConnection: AmqpConnection,
    private readonly traceService: TraceService
  ) {}

  startSubscription() {
    const handleCheckMessage: SubscriberHandler<object> = async (msg) => {
      if (!msg) {
        this.logger.error('Received empty check message')
        return new Nack(false)
      }

      try {
        if (this.messageHandlers?.onCheckMessage) {
          await this.messageHandlers.onCheckMessage(msg)
        }
      } catch (error) {
        this.logger.error(error, 'Unexpected error in handling check message')
        return new Nack()
      }
    }

    this.amqpConnection.createSubscriber<object>(
      handleCheckMessage,
      {
        exchange: CHECK_EXCHANGE,
        routingKey: CHECK_RESULT_KEY,
        queue: CHECK_RESULT_QUEUE,
        queueOptions: {
          channel: CONSUME_CHANNEL
        }
      },
      ORIGIN_HANDLER_NAME
    )
  }

  /**
   * 표절 검사 요청 메시지를 발행합니다.
   */
  @Span()
  async publishCheckRequestMessage(
    checkId: number,
    checkRequest: object
  ): Promise<void> {
    const span = this.traceService.startSpan(
      'publishCheckRequestMessage.publish'
    )

    await this.amqpConnection.publish(CHECK_EXCHANGE, CHECK_KEY, checkRequest, {
      messageId: String(checkId),
      persistent: true,
      type: CHECK_MESSAGE_TYPE
    })
    span.end()
  }

  /**
   * 메시지 핸들러 설정
   */
  setMessageHandlers(handlers: {
    onCheckMessage?: (msg: object) => Promise<void>
  }) {
    this.messageHandlers = handlers
  }

  private messageHandlers?: {
    onCheckMessage?: (msg: object) => Promise<void>
  }
}

@Injectable()
export class MandeuldangAMQPService {
  private readonly logger = new Logger(MandeuldangAMQPService.name)

  constructor(
    private readonly amqpConnection: AmqpConnection,
    private readonly traceService: TraceService
  ) {}

  //1. 큐 구독
  startSubscription() {
    const handleMandeuldangMessage: SubscriberHandler<object> = async (
      msg,
      raw
    ) => {
      if (!msg || !raw) {
        this.logger.error('Received empty mandeuldang message')
        return new Nack(false)
      }

      try {
        // 메시지 타입에 따라 적절한 핸들러로 라우팅
        const type = raw.properties?.type
        const handlerMap = this.getMessageHandlerMap()

        const handler = handlerMap[type]

        if (!handler) {
          this.logger.error(
            `Unknown MessageType found: ${raw.properties?.type}`
          )
          return new Nack(false)
        }

        await handler(msg)
        return
      } catch (error) {
        this.logger.error(
          error,
          'Unexpected error in handling mandeuldang result message'
        )
        return new Nack()
      }
    }

    this.amqpConnection.createSubscriber<object>(
      handleMandeuldangMessage,
      {
        exchange: MANDEULDANG_EXCHANGE,
        routingKey: MANDEULDANG_RESULT_KEY,
        queue: MANDEULDANG_RESULT_QUEUE
      },
      ORIGIN_HANDLER_NAME
    )
  }

  /**
   * Generator 실행 요청을 Iris로 publish합니다.
   */
  @Span()
  async publishGeneratorMessage(
    requestId: number,
    problemId: number,
    request: object
  ): Promise<void> {
    const span = this.traceService.startSpan('publishGeneratorMessage.publish')
    await this.amqpConnection.publish(
      MANDEULDANG_EXCHANGE,
      MANDEULDANG_REQUEST_KEY,
      request,
      {
        messageId: String(requestId),
        persistent: true,
        type: MANDEULDANG_GENERATOR_MESSAGE_TYPE
      }
    )
    span.end()
  }

  /**
   * Validator 실행 요청을 Iris로 publish합니다.
   */
  @Span()
  async publishValidatorMessage(
    requestId: number,
    problemId: number,
    request: object
  ): Promise<void> {
    const span = this.traceService.startSpan('publishValidatorMessage.publish')
    await this.amqpConnection.publish(
      MANDEULDANG_EXCHANGE,
      MANDEULDANG_REQUEST_KEY,
      request,
      {
        messageId: String(requestId),
        persistent: true,
        type: MANDEULDANG_VALIDATOR_MESSAGE_TYPE
      }
    )
    span.end()
  }

  @Span()
  async publishSolutionMessage(
    requestId: number,
    request: {
      problemId: number
      solutionLanguage: string
      solutionCode: string
      testcaseIds: number[]
    }
  ): Promise<void> {
    const span = this.traceService.startSpan('publishSolutionMessage.publish')

    try {
      await this.amqpConnection.publish(
        MANDEULDANG_EXCHANGE,
        MANDEULDANG_REQUEST_KEY,
        request,
        {
          messageId: String(requestId),
          persistent: true,
          type: MANDEULDANG_SOLUTION_MESSAGE_TYPE
        }
      )
    } finally {
      span.end()
    }
  }

  //handler 설정
  setMessageHandlers(handlers: {
    onGenerateResult?: (msg: object) => Promise<void>
    onValidateResult?: (msg: object) => Promise<void>
    onSolutionResult?: (msg: object) => Promise<void>
  }) {
    this.messageHandlers = handlers
  }

  private messageHandlers?: {
    onGenerateResult?: (msg: object) => Promise<void>
    onValidateResult?: (msg: object) => Promise<void>
    onSolutionResult?: (msg: object) => Promise<void>
  }

  private getMessageHandlerMap(): Record<
    string,
    ((msg: object) => Promise<void>) | undefined
  > {
    return {
      [MANDEULDANG_GENERATOR_MESSAGE_TYPE]:
        this.messageHandlers?.onGenerateResult,
      [MANDEULDANG_VALIDATOR_MESSAGE_TYPE]:
        this.messageHandlers?.onValidateResult,
      [MANDEULDANG_SOLUTION_MESSAGE_TYPE]:
        this.messageHandlers?.onSolutionResult
    }
  }
}
